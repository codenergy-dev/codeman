import { VaultError } from "../errors.ts";

/**
 * What tells one build of the Mac app from another. The build writes it into the app's code, which
 * the app's signature seals. See docs/operator/mac-app-build.md.
 */
export interface AppIdentity {
  /** The app's bundle identifier, which names its container. */
  readonly id: string;
  /** The app group that holds the socket. A development build is signed by no team, and has none. */
  readonly group: string | null;
}

declare const __CODEMAN_APP__: AppIdentity | undefined;

/** The app that this code was built into. From a clone's sources there is none, and it throws. */
export function builtIdentity(): AppIdentity {
  if (typeof __CODEMAN_APP__ === "undefined") {
    throw new VaultError("unsupported", "This part of Codeman runs only inside the Mac app.");
  }
  return __CODEMAN_APP__;
}
