import { isPlainObject } from "../canonical.ts";
import { ServiceError } from "../errors.ts";
import type { Context } from "../operations.ts";
import { checkKey, type ProviderName } from "../provider-keys.ts";
import { failure } from "../service-http.ts";
import { type Finding, finding } from "./findings.ts";
import { reading, reasonOf } from "./reasons.ts";
import { Records } from "./records.ts";

/** The accounts of the providers that the settings use, as the operator's own keys see them. */

const CREDITS = "https://openrouter.ai/api/v1/credits";
/** In USD. A task often costs less, and a run of several more. */
const LOW_CREDITS = 1;

export async function checkAccount(context: Context, service: ProviderName): Promise<Finding[]> {
  const about = { service };
  const both = (code: string) => [
    finding("provider.key", code, about),
    finding("provider.credits", code, about),
  ];
  const { credentials, settings } = context.vault.contents;
  const key = credentials[service];
  if (key === undefined) return both("not-connected");
  const organization = settings[`${service}.organization`];
  if (service === "salad" && isOther(context, organization)) return both("other-account");
  try {
    await checkKey(context, service, key, organization);
  } catch (error) {
    if (!(error instanceof ServiceError) || error.kind === "cancelled") throw error;
    return both(error.kind === "refused" ? "refused" : reasonOf(error));
  }
  const accepted = finding("provider.key", "accepted", about);
  if (service !== "openrouter") {
    // Neither has an address for it among those that docs/web/ records.
    return [accepted, finding("provider.credits", "not-visible", about)];
  }
  const credits = await reading(() => creditsLeft(context, key));
  if ("reason" in credits) return [accepted, finding("provider.credits", credits.reason, about)];
  const { value: left } = credits;
  const code = left <= 0 ? "none" : left < LOW_CREDITS ? "low" : "left";
  return [accepted, finding("provider.credits", code, about)];
}

/** Whether the repositories read so far use Salad in another organization than the operator. */
function isOther(context: Context, organization: string | undefined): boolean {
  return Records.of(context).setups.some(
    ({ uses, salad }) =>
      uses?.includes("salad") && salad !== undefined && salad.organization !== organization,
  );
}

/** What is left never leaves the broker, only whether it is enough. */
async function creditsLeft({ services: { http }, signal }: Context, key: string): Promise<number> {
  const headers = { Authorization: `Bearer ${key}` };
  const answer = await http.json("openrouter", CREDITS, { headers, signal });
  const data = isPlainObject(answer) ? answer.data : undefined;
  const { total_credits: bought, total_usage: used } = isPlainObject(data) ? data : {};
  if (typeof bought !== "number" || typeof used !== "number") {
    throw failure("openrouter", "unreadable");
  }
  return bought - used;
}
