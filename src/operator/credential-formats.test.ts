import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { newPem } from "../testing/planted.ts";
import { drawn, findFormats } from "./credential-formats.ts";
import { BETWEEN_GROUPS, BETWEEN_TEXTS } from "./readings.ts";

const parts = (text: string) => findFormats(text).map(({ start, end }) => text.slice(start, end));
const json = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const letters = () => randomBytes(18).toString("hex").toUpperCase();
const signed = () =>
  `${json({ alg: "ES256" })}.${json({ sub: "one" })}.${randomBytes(64).toString("base64url")}`;

/** Each format, by what the vault never held. */
const FORMATS: Record<string, string> = {
  "a classic token of GitHub": `ghp_${letters()}`,
  "a fine-grained token of GitHub": `github_pat_${letters()}_${letters()}`,
  "a user's token of an App": `ghu_${letters()}`,
  "a user's token of an OAuth app": `gho_${letters()}`,
  "a refresh token": `ghr_${letters()}`,
  "an installation's token": `ghs_${letters()}`,
  "a job's token": `gha_${letters()}`,
  "a key of OpenRouter": `sk-or-v1-${randomBytes(32).toString("hex")}`,
  "a key of OpenRouter without a version": `sk-or-${letters()}`,
  "a key of Runpod": `rpa_${letters()}`,
  "a key of Google Cloud": `AIza${"aB3-_".repeat(7)}`,
  "a signed token": signed(),
  "a private key": newPem().trim(),
  "an encrypted private key": newPem().trim().replaceAll("RSA PRIVATE", "ENCRYPTED PRIVATE"),
};

test("R-6: each known format is found, whole, wherever it is", () => {
  for (const [name, credential] of Object.entries(FORMATS)) {
    assert.deepEqual(parts(credential), [credential], name);
    for (const [before, after] of [
      ["Authorization: Bearer ", "\n"],
      ['{"key":"', '"}'],
      ["https://x:", "@github.com/acme/site"],
      ["KEY=", " and more"],
      ["(", ")"],
      ["[", "]."],
    ] as const) {
      const text = `${before}${credential}${after}`;
      assert.deepEqual(parts(text), [credential], `${name} in ${JSON.stringify(text)}`);
    }
    const both = `${credential} ${credential}`;
    assert.equal(parts(both).length, 2, name);
  }
});

test("R-6: a private key without its end goes on to the end of its texts", () => {
  const lines = newPem().trim().split("\n");
  const cut = lines.slice(0, 9).join("\n");
  assert.deepEqual(parts(`log ${cut}`), [cut]);
  assert.deepEqual(parts(`log ${cut.replaceAll("\n", "\\n")}`), [cut.replaceAll("\n", "\\n")]);
  // A log is often a list, with a line in each text.
  const [within, beyond] = [BETWEEN_TEXTS, BETWEEN_GROUPS].map((one) => String.fromCharCode(one));
  const list = lines.join(within);
  assert.deepEqual(parts(`log ${list}${beyond}other`), [list]);
  assert.deepEqual(parts(`log ${lines.slice(0, 4).join(within)}${beyond}other`), [
    lines.slice(0, 4).join(within),
  ]);
});

test("R-7: what only looks like a credential is not one", () => {
  for (const text of [
    "gha_cache_of_the_workflow",
    "ghs_installation_tokens_are_short",
    "ghp_short1",
    "the prefixes ghp_, gho_, ghu_, ghs_, ghr_ and github_pat_",
    "github_pat_permissions_of_the_repository",
    "sk-or-v1-",
    "sk-or-v1-abc...def",
    "rpa_account_identifier",
    "AIza",
    `AIza${"a".repeat(80)}`,
    "eyJhbGciOiJFUzI1NiJ9",
    `${json({ next: "page", after: 1000 })}`,
    "eyJhbGciOiJFUzI1NiJ9.is.not-signed",
    "api.eyJ.example.com",
    "-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----",
    "-----BEGIN CERTIFICATE-----",
    "refs/heads/main.lock",
    randomBytes(20).toString("hex"),
    `sha256:${randomBytes(32).toString("hex")}`,
    "0199c1c2-7a3e-7b4e-8f00-1234567890ab",
    "projects/123456789012/locations/global/workloadIdentityPools/codeman-operator",
    "codeman-operator@my-project-1.iam.gserviceaccount.com",
    "ghcr.io/acme/site@sha256",
  ]) {
    assert.deepEqual(parts(text), [], text);
  }
});

test("R-6: something random that looks like a credential is drawn again", () => {
  const draws = [`x${FORMATS["a refresh token"]}`, `rpa_${letters()}`, "plain", "never drawn"];
  assert.equal(
    drawn(() => draws.shift() as string, String),
    "plain",
  );
  assert.deepEqual(draws, ["never drawn"]);
});
