import type { AppIdentity } from "../operator/app/identity.ts";

/**
 * The two kinds of the Mac app. They share no container, name or file, so one is never taken for
 * the other. See docs/operator/mac-app-build.md.
 */

export type Processor = "x64" | "arm64";
export const PROCESSORS: readonly Processor[] = ["x64", "arm64"];
/** The app's own program, its Node.js, and the entry of its CLI. */
export type Program = "app" | "node" | "cli";
export const PROGRAMS: readonly Program[] = ["app", "node", "cli"];

export interface Build extends AppIdentity {
  readonly kind: "development" | "release";
  /** What the person sees, and the name of the `.app`. */
  readonly name: string;
  /** For `codesign`: `-` signs with no identity. */
  readonly signer: string;
  readonly team: string | null;
  /** The provisioning profile, which allows the keychain's access group. */
  readonly profile: string | null;
}

const ID = "dev.codenergy.codeman";
export const TEAM = /^[A-Z0-9]{10}$/;

export const DEVELOPMENT: Build = {
  kind: "development",
  name: "Codeman Development",
  id: `${ID}.development`,
  group: null,
  signer: "-",
  team: null,
  profile: null,
};

export function releaseBuild(signer: string, team: string, profile: string): Build {
  if (!TEAM.test(team)) throw new Error("A team's identifier has 10 capital letters and digits.");
  if (signer === "" || signer === "-") throw new Error("A release needs a signing identity.");
  return {
    kind: "release",
    name: "Codeman",
    id: ID,
    group: `${team}.codeman`,
    signer,
    team,
    profile,
  };
}

/** The identifier of each program, which for the CLI's entry also names its container. */
export function identifierOf({ id }: Build, program: Program): string {
  return program === "app" ? id : `${id}.${program}`;
}
