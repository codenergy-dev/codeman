import { isPlainObject } from "../canonical.ts";
import { discardedKeys, GOOGLE_NAMES, heldKeys, operatorIdentity } from "../google.ts";
import { removalOf } from "../google-setup.ts";
import type { Context } from "../operations.ts";
import { type Finding, finding } from "./findings.ts";
import { type Reading, reading } from "./reasons.ts";

/** The keys that Google accepts from the operator's vaults, against those that this one gave up. */

const CHECK = "google.keys";
const IAM = "https://iam.googleapis.com/v1";

/** `reader` is the one of `GoogleCloud`; undefined when Google Cloud is not connected. */
export async function checkKeys(
  context: Context,
  reader: Reading<(url: string) => Promise<unknown>> | undefined,
): Promise<Finding[]> {
  const own = context.services.google.connected(context);
  if (!own || !reader) return [finding(CHECK, "not-connected")];
  if ("reason" in reader) return [finding(CHECK, reader.reason)];
  const { provider } = operatorIdentity(own.project, own.number);
  const answer = await reading(() => reader.value(`${IAM}/${provider}`));
  if ("reason" in answer) return [finding(CHECK, answer.reason)];
  const accepted = keyIds(answer.value);
  if (!accepted) return [finding(CHECK, "unexpected")];

  const { contents } = context.vault;
  // A key of another project is not in this provider, and nothing here reads that one.
  const here = ({ project }: { project: string }) => project === own.project;
  const { used, next } = heldKeys(contents);
  const held = [used, next].filter((one) => one !== undefined).map(({ kid }) => kid);
  const givenUp = discardedKeys(contents)
    .filter(here)
    .map(({ kid }) => kid)
    .filter((kid) => accepted.includes(kid));
  const others = accepted.filter((kid) => !held.includes(kid) && !givenUp.includes(kid));
  const findings = [
    ...(givenUp.length > 0
      ? [
          finding(CHECK, "given-up", {
            total: givenUp.length,
            ...removalOf(own.project, givenUp),
          }),
        ]
      : []),
    ...(others.length > 0 ? [finding(CHECK, "others", { total: others.length })] : []),
  ];
  return findings.length > 0 ? findings : [finding(CHECK, "only-own")];
}

/** The IDs of the uploaded keys; undefined when the answer does not have the form of a provider. */
function keyIds(provider: unknown): string[] | undefined {
  const oidc = isPlainObject(provider) ? provider.oidc : undefined;
  if (!isPlainObject(oidc) || oidc.issuerUri !== GOOGLE_NAMES.issuer) return undefined;
  if (typeof oidc.jwksJson !== "string") return undefined;
  try {
    const { keys } = JSON.parse(oidc.jwksJson);
    const ids = keys.map((key: { kid?: unknown }) => key.kid);
    return ids.every((id: unknown) => typeof id === "string")
      ? [...new Set<string>(ids)]
      : undefined;
  } catch {
    return undefined;
  }
}
