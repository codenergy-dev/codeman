import { ServiceError } from "../errors.ts";

/** Something that was read, or the reason why it was not, as a code of the catalogue. */
export type Reading<T> = { readonly value: T } | { readonly reason: string };

/**
 * What a read gave, or why it failed. A refusal, such as `busy` or `locked`, is not about the
 * service, so it ends the whole operation, which is asked again.
 */
export async function reading<T>(read: () => T | Promise<T>): Promise<Reading<T>> {
  try {
    return { value: await read() };
  } catch (error) {
    if (!(error instanceof ServiceError) || error.kind === "cancelled") throw error;
    return { reason: reasonOf(error) };
  }
}

export function reasonOf({ kind, status }: ServiceError): string {
  switch (kind) {
    case "refused":
      return status === 403 ? "no-permission" : "refused";
    case "limited":
      return "limited";
    case "unreachable":
    case "slow":
      return "unreachable";
    default:
      // GitHub also answers 404 for what the sign-in may not see.
      return status === 404 ? "not-found" : "unexpected";
  }
}
