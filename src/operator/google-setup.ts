import { CODEMAN_REPOSITORY } from "../action.ts";
import { fileAddress } from "./documentation.ts";
import type { Form } from "./forms.ts";

/**
 * How a person gets the setup script of Google Cloud, `google-setup.sh`: at one commit of
 * Codeman's repository, and run only when its content is the one below. See
 * docs/operator/credentials.md#the-setup-script.
 */

const PATH = "src/operator/google-setup.sh";
/** What pins the script. The page above says how to change it, and a test compares both. */
export const SETUP_COMMIT = "65c868c118f7631e7adb14fdf1078507f4abd076";
export const SETUP_SHA256 = "af324f4e46bdc7d13a0161f22d6e102357d92c0954e6ed4b1265e27b007dbbe8";
/** The name that the script has in Cloud Shell. */
const FILE = "codeman-operator.sh";

/** What a person pastes in a shell: one line, with nothing that they would not see. */
export const COMMAND: Form = { type: "text", max: 1000, pattern: /[\x20-\x7e]+/ };
export const ADDRESS: Form = { type: "text", max: 2000, pattern: /https?:\/\/[\x21-\x7e]+/ };
/** The ID that a public key has at Google, as `publicJwk` computes it. */
export const KEY_ID = /^[0-9a-f]{32}$/;

export interface Setup {
  /** What an owner of the project pastes in Cloud Shell, on one line. It has nothing secret. */
  readonly command: string;
  /** Where the script is read before that. */
  readonly source: string;
}

/**
 * The setup of a project, for a public key as `publicPoint` gives it. The script then offers to
 * remove the keys that the new one replaces, by their IDs.
 */
export function setupOf(project: string, point: string, replaced: readonly string[] = []): Setup {
  return scriptWith(project, point, ...(replaced.length > 0 ? removing(replaced) : []));
}

/** What only removes keys from a project, by their IDs. */
export function removalOf(project: string, kids: readonly string[]): Setup {
  return scriptWith(project, ...removing(kids));
}

function removing(kids: readonly string[]): string[] {
  if (kids.length === 0 || !kids.every((kid) => KEY_ID.test(kid))) {
    throw new TypeError("Only the ID of a key is removed.");
  }
  return ["--remove", ...kids];
}

function scriptWith(...args: string[]): Setup {
  for (const value of args) {
    // They go in the command as they are, so nothing in them may mean something to a shell.
    if (!/^[A-Za-z0-9._-]+$/.test(value)) {
      throw new TypeError("A value of the command would need quotes.");
    }
  }
  const address = `https://raw.githubusercontent.com/${CODEMAN_REPOSITORY}/${SETUP_COMMIT}/${PATH}`;
  return {
    command: [
      `curl -fsSL -o ${FILE} ${address}`,
      `echo '${SETUP_SHA256}  ${FILE}' | sha256sum -c`,
      `bash ${FILE} ${args.join(" ")}`,
    ].join(" && "),
    source: fileAddress(PATH, SETUP_COMMIT),
  };
}
