import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Claims, readCondition, refusedBy, type Verdict, verdictOf } from "./condition.ts";

const claims: Claims = {
  repository: "acme/app",
  repository_id: "111111111",
  repository_owner_id: "123456789",
  workflow_ref: "acme/app/.github/workflows/codeman.yml@refs/heads/main",
  job_workflow_ref: "codenergy-dev/codeman/.github/workflows/stage.yml@0a1b",
};

function verdict(text: string, given: Claims = claims, mapping?: Claims): Verdict | "unread" {
  const condition = readCondition(text, mapping);
  return condition ? verdictOf(condition, given) : "unread";
}

test("the conditions of the documentation admit Codeman's jobs, and refuse the others", () => {
  const page = readFileSync("docs/installation/setup.md", "utf8");
  const documented = [...page.matchAll(/^CONDITION="(.*)"$/gm)].map(([, text = ""]) =>
    text.replace("$ORG_ID", "123456789"),
  );
  assert.equal(documented.length, 2);
  for (const text of documented) {
    const condition = readCondition(text);
    assert.ok(condition, text);
    assert.equal(verdictOf(condition, claims), "admits");
    const others: [Claims, string][] = [
      [{ repository_owner_id: "987654321" }, "repository_owner_id"],
      [{ workflow_ref: "acme/app/.github/workflows/ci.yml@refs/heads/main" }, "workflow_ref"],
      [{ workflow_ref: `${claims.workflow_ref}2` }, "workflow_ref"],
      [{ job_workflow_ref: "acme/app/.github/workflows/stage.yml@0a1b" }, "job_workflow_ref"],
    ];
    if (text.includes("repository_id")) others.push([{ repository_id: "3" }, "repository_id"]);
    for (const [change, by] of others) {
      const other = { ...claims, ...change };
      assert.equal(verdictOf(condition, other), "refuses", by);
      assert.equal(refusedBy(condition, other)[0], by);
    }
  }
});

test("what depends on a claim that is not known is not known, unless the rest decides", () => {
  const cases: [string, Verdict][] = [
    ["assertion.sub == 'x'", "unknown"],
    ["assertion.sub != 'x'", "unknown"],
    ["!(assertion.sub == 'x')", "unknown"],
    ["assertion.sub == 'x' && assertion.repository == 'acme/other'", "refuses"],
    ["assertion.sub == 'x' || assertion.repository == 'acme/app'", "admits"],
    ["assertion.sub == 'x' || assertion.repository == 'acme/other'", "unknown"],
    ["assertion.repository in ['acme/app', assertion.sub]", "admits"],
    ["assertion.repository in ['acme/other', assertion.sub]", "unknown"],
    ["assertion.sub in ['acme/other']", "unknown"],
    ["(assertion.sub + 'x').startsWith('a')", "unknown"],
  ];
  for (const [text, expected] of cases) assert.equal(verdict(text), expected, text);
});

test("the operators keep the order and the meaning that CEL gives them", () => {
  const cases: [string, Verdict][] = [
    ["true || false && false", "admits"],
    ["(true || false) && false", "refuses"],
    ["!false && true", "admits"],
    ["true", "admits"],
    ['assertion.repository == "acme/app"', "admits"],
    ["assertion.repository in []", "refuses"],
    ["assertion.repository in ['acme/other', 'acme/app',]", "admits"],
    ["assertion.repository.endsWith('/app')", "admits"],
    ["assertion.repository != 'acme/app'", "refuses"],
    // Names are compared with their case.
    ["assertion.repository == 'Acme/app'", "refuses"],
    // A text is not a truth.
    ["assertion.repository", "unknown"],
  ];
  for (const [text, expected] of cases) assert.equal(verdict(text), expected, text);
});

test("an attribute counts as the claim that the mapping copies to it, and as nothing else", () => {
  const text = "attribute.owner == '123456789'";
  assert.equal(
    verdict(text, claims, { "attribute.owner": "assertion.repository_owner_id" }),
    "admits",
  );
  assert.equal(verdict(text, claims, { "attribute.owner": "'123456789'" }), "unread");
  assert.equal(verdict(text), "unread");
});

test("a condition with anything else is not read, so nobody is told that it is right", () => {
  const others = [
    "assertion.repository.matches('acme/.*')",
    "assertion.repository.startsWith('acme') ? true : false",
    "has(assertion.repository)",
    "assertion.repository == r'acme/app'",
    "assertion.repository == 'acme\\/app'",
    "assertion['repository'] == 'acme/app'",
    "assertion.repository_owner_id == 123456789",
    "assertion.repository == 'acme/app' // the app",
    "assertion.repository == 'acme/app' &&",
    "assertion.repository == 'acme/app' 'x'",
    "(assertion.repository == 'acme/app'",
    "assertion.a.b == 'x'",
    "request.time < timestamp('2020')",
    "'''acme''' == 'acme'",
  ];
  for (const text of others) assert.equal(verdict(text), "unread", text);
});
