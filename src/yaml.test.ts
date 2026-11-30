import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import { parseYaml, type YamlNode } from "./yaml.ts";

/** `${{ inner }}`, a workflow expression. */
const expr = (inner: string): string => `\${{ ${inner} }}`;

/** A node as plain data: scalars as text, lists as arrays, mappings as objects. */
function plain(node: YamlNode): unknown {
  if (node.kind === "scalar") return node.text;
  if (node.kind === "list") return node.items.map(plain);
  return Object.fromEntries(node.entries.map((entry) => [entry.key, plain(entry.value)]));
}

function read(text: string): unknown {
  const parsed = parseYaml(text);
  assert.ok(parsed.ok, parsed.ok ? "" : `line ${parsed.line}: ${parsed.error}`);
  return parsed.ok ? plain(parsed.value) : undefined;
}

function error(text: string): string {
  const parsed = parseYaml(text);
  assert.ok(!parsed.ok, text);
  return parsed.ok ? "" : `line ${parsed.line}: ${parsed.error}`;
}

/**
 * The reader's result is what the `yaml` package reads, with every scalar as text: whatever it
 * accepts means the same in YAML.
 */
function same(text: string): void {
  const texts = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(texts)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, texts(item)]))
        : value === null
          ? ""
          : String(value);
  assert.deepEqual(read(text), texts(parse(text)), text);
}

test("reads anchors and aliases, as YAML does", () => {
  const text = [
    "jobs:",
    "  plan:",
    "    secrets: &codeman",
    `      A: ${expr("secrets.A")}`,
    `      B: ${expr("secrets.B")}`,
    "    permissions: &read",
    "      contents: read",
    "  route:",
    "    secrets: *codeman # the same",
    "    permissions: *read",
    "    needs: [plan]",
    "list:",
    "  - &one first",
    "  - *one",
    "  - &item",
    "    name: x",
  ].join("\n");
  assert.deepEqual(read(text.split("\n").slice(0, 11).join("\n")), {
    jobs: {
      plan: {
        secrets: { A: `${expr("secrets.A")}`, B: `${expr("secrets.B")}` },
        permissions: { contents: "read" },
      },
      route: {
        secrets: { A: `${expr("secrets.A")}`, B: `${expr("secrets.B")}` },
        permissions: { contents: "read" },
        needs: ["plan"],
      },
    },
  });
  same(text.split("\n").slice(0, 14).join("\n"));
  assert.deepEqual(read("permissions: {} # none"), { permissions: {} });
  assert.equal(error("a: *missing"), "line 1: `*missing` names no anchor before it.");
  assert.equal(error("a: &x b\nc: &y *x"), "line 2: an alias cannot have an anchor.");
  assert.equal(error("a: &x b\nc: *x d"), "line 2: expected only a comment after `*x`.");
  assert.equal(error("a: !!str b"), "line 1: tags (`!`) are not read.");
  assert.equal(
    error("a:\n  <<: *x"),
    "line 2: merge keys (`<<`) are not read: repeat the entries.",
  );
  assert.equal(
    error(text),
    "line 15: expected a value after the anchor, on the same line.",
    "an anchored item that is a block",
  );
});

test("reads block scalars, literal and folded, with their chomping", () => {
  const cases = [
    "run: |\n  echo a\n  echo b\nnext: x",
    "run: |-\n  echo a\n\n  echo b\n\n\nnext: x",
    "run: |+\n  a\n\n\nnext: x",
    "run: >\n  a\n  b\n\n  c\n    indented\n  d\nnext: x",
    "run: >-\n  github.event_name == 'schedule' ||\n  github.event_name == 'workflow_dispatch'\nnext: x",
    "if: >-\n  a\n\n\n  b\n",
    "run: |2\n    two more\n  base\n",
    "run: |\n  # not a comment\n  echo $X # nor this\n# a comment\nnext: x",
    "run: |\nnext: x",
    "list:\n  - run: |\n      a\n      b\n    name: c\n",
  ];
  for (const text of cases) same(text);
  assert.deepEqual(read("run: |\n  a\n  b\n"), { run: "a\nb\n" });
  assert.equal(error("run: |-+\n  a"), "line 1: expected `|` or `>`, then `-` or `+` and a digit.");
});

test("reads quoted strings with their escapes, and plain values with expressions", () => {
  const cases = [
    `a: "x \\"y\\" \\\\ \\n \\t \\u00e9 \\x41" # comment`,
    "a: 'it''s # not a comment'",
    `a: "#\${{ matrix.task.number }} \${{ matrix.task.title }}"`,
    `a: ${expr("inputs.task")}`,
    "if: needs.select.outputs.action != '' && needs.select.outputs.action != 'none'",
    `a: ${expr("fromJSON(inputs.task).needs-agent == 'true'")}`,
    "url: http://example.com/#anchor",
    'cron: "0 9 * * *"',
    "a: [x, 'y z', \"w,v\", a-b]",
    "a: []",
    '"on":\n  push: x',
    "runs-on: ubuntu-26.04",
    "with:\n  fetch-depth: 0\n  node.version: 24",
  ];
  for (const text of cases) same(text);
  assert.deepEqual(read(`a: ${expr("inputs.task")} # the task`), { a: `${expr("inputs.task")}` });
  assert.equal(error(`a: "x \\q"`), "line 1: the value of `a` is not a plain value.");
  assert.equal(error(`a: "open`), "line 1: the value of `a` is not a plain value.");
  assert.equal(error("a: b: c"), "line 1: the value of `a` is not a plain value.");
  assert.equal(error("a: %x"), "line 1: the value of `a` is not a plain value.");
  assert.equal(error("a: [b, c"), "line 1: an item of `a` is not a plain value.");
  assert.equal(error(`a: [${expr("b")}]`), "line 1: an item of `a` is not a plain value.");
  assert.equal(
    error("a: { b: c }"),
    "line 1: the value of `a` is in braces, which Codeman does not read: write each `name: value` on its own line, indented under `a:`.",
  );
});

test("keeps the settings' rules on lists, indentation and duplicates", () => {
  assert.equal(error("a:\n\t- b"), "line 2: indent with spaces, not tabs.");
  assert.equal(error("a:\n  - - b"), "line 2: a list item cannot be a list.");
  assert.equal(error("a: b\na: c"), "line 2: `a` appears twice.");
  assert.equal(error("a: b\n  c: d"), "line 2: unexpected indentation.");
  assert.equal(error("- a"), "line 1: expected `name: value`.");
  // A tab inside a block scalar's text is text.
  assert.deepEqual(read("run: |\n  a\tb\n"), { run: "a\tb\n" });
  same("a:\n- b\n- c: d\n  e: f\n");
});

test("reads Codeman's own templates as YAML does", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of [
    "templates/codeman.yml",
    "templates/codeman-task.yml",
    ".github/workflows/select.yml",
    ".github/workflows/stage.yml",
    ".github/workflows/ci.yml",
  ]) {
    same(readFileSync(file, "utf8"));
  }
});
