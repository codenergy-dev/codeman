import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Argument, needOf, type Operation, readArguments } from "./operations.ts";
import { newRequestNumber, requestBytes } from "./request.ts";
import { readRequest } from "./request-reader.ts";
import {
  type Asked,
  LANGUAGES,
  type Language,
  pairs,
  problems,
  type Sentence,
  sentenceOf,
  sentences,
  shownRequest,
  shownText,
  texts,
} from "./sentences.ts";
import { SERVICE_OPERATIONS } from "./service-operations.ts";
import { newVaultId } from "./vault.ts";
import { VAULT_OPERATIONS } from "./vault-operations.ts";

interface Example {
  readonly name: string;
  readonly asked?: Asked;
  readonly text?: string;
  readonly bytes?: string;
  readonly shown?: Readonly<Record<Language, { readonly title: string; readonly rows: unknown }>>;
}
const examples = JSON.parse(
  readFileSync(new URL("./request-examples.json", import.meta.url), "utf8"),
) as { asked: Asked; good: Example[]; bad: Example[] };

const bytesOf = ({ text = "", bytes }: Example) =>
  bytes === undefined ? Buffer.from(text, "utf8") : Buffer.from(bytes, "base64url");

test("P-14, T-3, T-4: the shared requests are shown as they say, or refused", () => {
  for (const example of examples.good) {
    assert.deepEqual(Object.keys(example.shown ?? {}), LANGUAGES);
    for (const language of LANGUAGES) {
      const read = readRequest(bytesOf(example));
      const { title, rows } = shownRequest(read, example.asked as Asked, language);
      assert.deepEqual({ title, rows }, example.shown?.[language], example.name);
    }
  }
  // Without this one, the bad requests could be refused for what they have in common.
  assert.ok(
    examples.good.some(
      ({ asked }) => asked && JSON.stringify(asked) === JSON.stringify(examples.asked),
    ),
  );
  for (const example of examples.bad) {
    assert.throws(
      () => shownRequest(readRequest(bytesOf(example)), examples.asked),
      { code: "bad-input" },
      example.name,
    );
  }
});

/** A value in the form of an argument, which a sentence must then show. */
function valueFor(name: string, { form }: Argument, when: Sentence["when"]): unknown {
  if (when?.[name] !== undefined) return when[name];
  if (form.type === "choice") return form.of[0];
  if (form.type === "boolean") return true;
  if (form.type === "integer") return form.least;
  if (form.type === "bytes") return Buffer.alloc(form.length, 7).toString("base64url");
  const known: Record<string, string> = {
    key: "planted-key-of-the-test-0123456789",
    "client-id": "Iv23liPLANTEDclient1",
    project: "planted-project",
    "project-number": "123456789012",
  };
  return known[name] ?? "planted-name";
}

/** The declarations whose confirmation a person reads. */
const confirmed = [...VAULT_OPERATIONS, ...SERVICE_OPERATIONS].filter((operation) =>
  ["unlock", "proof", "password-proof"].includes(needOf(operation)),
);

/** The sentences of one declaration: one, or one for each service that it takes. */
function sentencesFor({ name, arguments: declared }: Operation): Sentence[] {
  return sentences.filter(
    ({ operation, when = {} }) =>
      operation === name &&
      Object.entries(when).every(([argument, value]) => {
        const form = declared[argument]?.form;
        return form?.type === "choice" && form.of.includes(value);
      }),
  );
}

test("T-1, T-4: each operation with a proof has a sentence with every argument and fact", () => {
  const used = new Set<Sentence>();
  for (const operation of confirmed) {
    const found = sentencesFor(operation);
    const { service } = operation.arguments;
    const services = service?.form.type === "choice" ? service.form.of : [undefined];
    assert.deepEqual(
      found.map(({ when }) => when?.service),
      services,
      operation.name,
    );
    for (const sentence of found) {
      used.add(sentence);
      const args = Object.fromEntries(
        Object.entries(operation.arguments).map(([name, argument]) => [
          name,
          valueFor(name, argument, sentence.when),
        ]),
      );
      const vault = newVaultId();
      const facts = operation.facts.map(({ name }) => `what is said of ${name}`);
      const bytes = requestBytes({
        vault,
        number: newRequestNumber(),
        operation,
        expires: new Date(0),
        args: readArguments(operation, args),
        facts,
      });
      const asked = { vault, operation: operation.name, args };
      assert.equal(sentenceOf(asked), sentence);
      const { title, rows } = shownRequest(readRequest(bytes), asked);
      const inPortuguese = shownRequest(readRequest(bytes), asked, "pt-BR");
      assert.equal(inPortuguese.rows.length, rows.length);
      assert.equal(inPortuguese.notes.length, sentence.notes?.length ?? 0);
      assert.notEqual(title, "");
      // What is left out is exactly what the operation declares as technical.
      const shown = Object.entries(operation.arguments).filter(([, one]) => !one.technical);
      assert.equal(rows.length, shown.length + facts.length, operation.name);
      for (const [index, [name, argument]] of shown.entries()) {
        const [label, value] = rows[index] as [string, string];
        const sent = String(args[name]);
        assert.notEqual(label, "");
        if (argument.secret) {
          assert.equal(value, `hidden, ${sent.length} characters`);
          assert.ok(!JSON.stringify(rows).includes(sent));
        } else {
          assert.equal(value, pairs[`arg.${name}`]?.values?.[sent]?.en ?? sent);
        }
      }
      assert.deepEqual(
        rows.slice(shown.length).map(([, value]) => value),
        facts,
      );
      assert.equal(sentence.class, operation.class);
    }
  }
  assert.equal(used.size, sentences.length, "a sentence is of no operation");
});

test("T-1: every value that Codeman chooses has words of its own, in each language", () => {
  for (const operation of confirmed) {
    for (const [name, { form }] of Object.entries(operation.arguments)) {
      const values =
        form.type === "choice" ? form.of : form.type === "boolean" ? [true, false] : [];
      for (const value of values) {
        assert.ok(pairs[`arg.${name}`]?.values?.[String(value)], `${name} ${value}`);
      }
    }
  }
  const languages = new Set<string>();
  const look = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("en" in value) for (const text of Object.values(value)) assert.notEqual(text, "");
    if ("en" in value) languages.add(Object.keys(value).sort().join());
    else for (const inner of Object.values(value)) look(inner);
  };
  look([texts, pairs, problems, sentences]);
  assert.deepEqual([...languages], ["en,pt-BR"]);
});

test("T-2: an operation without a sentence has no text", () => {
  for (const asked of [
    { operation: "vault.create", args: {} },
    { operation: "service.connect", args: { service: "planted" } },
    { operation: "service.connect", args: { service: "github" } },
    { operation: "service.check", args: { service: "github" } },
    { operation: "constructor", args: {} },
  ]) {
    assert.throws(() => sentenceOf(asked), { code: "unsupported" });
  }
});

test("T-3: what a terminal obeys, turns the text around or has no width is shown as a code", () => {
  const cases: [string, string][] = [
    ["plain é 日本 😀", "plain é 日本 😀"],
    ["\x1b[31mred", "\\u{1b}[31mred"],
    ["one\r\ntwo\u2028three\u2029\u0085", "one\\u{d}\\u{a}two\\u{2028}three\\u{2029}\\u{85}"],
    ["\u202eevil\u2066\u200f", "\\u{202e}evil\\u{2066}\\u{200f}"],
    ["a\u200bb\u200dc\ufeffd\u00ade", "a\\u{200b}b\\u{200d}c\\u{feff}d\\u{ad}e"],
    ["\0\x07\x7f\x9b", "\\u{0}\\u{7}\\u{7f}\\u{9b}"],
    ["tag\u{e0041}", "tag\\u{e0041}"],
  ];
  for (const [text, shown] of cases) assert.equal(shownText(text), shown);
});

test("T-8: the text of an unlock says who may read until the vault locks", () => {
  const { notes = [] } = sentenceOf({ operation: "vault.unlock", args: {} });
  assert.match(String(notes[0]?.en), /every program of your user can make safe reads/);
  assert.match(String(notes[1]?.en), /15 minutes after your last confirmation/);
});
