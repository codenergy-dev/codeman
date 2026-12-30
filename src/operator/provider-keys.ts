import { isPlainObject } from "./canonical.ts";
import { ServiceError } from "./errors.ts";
import type { Context } from "./operations.ts";
import { Refusal } from "./refusal.ts";
import { failure } from "./service-http.ts";
import { TITLES } from "./service-names.ts";

/** The providers that the vault reaches with a key. See docs/operator/credentials.md#openrouter. */

export const PROVIDERS = ["openrouter", "runpod", "salad"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

/** What a key may do, as far as its provider says. */
export const KEY_PERMISSIONS: Readonly<Record<ProviderName, string>> = {
  openrouter: "a management key; OpenRouter does not report whether it is read only",
  runpod: "not reported by Runpod",
  salad: "everything that its Salad user can do, spending credits included",
};

/** How the credentials of other services start, for who copies the wrong one. */
const OTHERS = /^(?:sk-or-|gh[a-z]_|github_pat_|-----BEGIN|eyJ|AIza|ya29\.)/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,100}$/;

/** Refuses a text that is a credential of another service, before it is sent anywhere. */
export function refuseForeignKey(provider: ProviderName, key: string): void {
  const own = provider === "openrouter" ? key.startsWith("sk-or-") : !OTHERS.test(key);
  if (!own) {
    throw new Refusal("bad-arguments", `That is not a key of ${TITLES[provider]}.`);
  }
}

/**
 * The smallest read that proves a key works, always a `GET`. It gives the account that the key is
 * of, when the provider says it.
 */
export async function checkKey(
  { services: { http }, signal }: Context,
  provider: ProviderName,
  key: string,
  organization = "",
): Promise<string | undefined> {
  switch (provider) {
    case "openrouter": {
      const headers = { Authorization: `Bearer ${key}` };
      const url = "https://openrouter.ai/api/v1/key";
      const answer = await http.json(provider, url, { headers, signal });
      // Its `label` shows a part of the key, so nothing of the answer goes further.
      const data = isPlainObject(answer) ? answer.data : undefined;
      if (!isPlainObject(data) || typeof data.is_management_key !== "boolean") {
        throw failure(provider, "unreadable");
      }
      if (!data.is_management_key) {
        throw new ServiceError(
          "refused",
          "This OpenRouter key is not a management key, so it cannot read the account's keys.",
        );
      }
      return undefined;
    }
    case "runpod": {
      const headers = { Authorization: `Bearer ${key}` };
      const url = "https://api.runpod.io/v2/account";
      const answer = await http.json(provider, url, { headers, signal });
      const id = isPlainObject(answer) ? answer.id : undefined;
      if (typeof id !== "string" || !ACCOUNT.test(id)) throw failure(provider, "unreadable");
      return id;
    }
    case "salad": {
      const headers = { "Salad-Api-Key": key };
      const url = `https://api.salad.com/api/public/organizations/${organization}/quotas`;
      try {
        const answer = await http.json(provider, url, { headers, signal });
        if (!isPlainObject(answer)) throw failure(provider, "unreadable");
      } catch (error) {
        if (error instanceof ServiceError && error.status === 404) {
          throw new ServiceError(
            "refused",
            `This Salad key does not reach the organization ${organization}.`,
            { status: 404 },
          );
        }
        throw error;
      }
      return organization;
    }
  }
}
