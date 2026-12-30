import { CODEMAN_REPOSITORY } from "../action.ts";
import { fileAddress } from "./documentation.ts";

/**
 * How a person gets the setup script of Google Cloud, `google-setup.sh`: at one commit of
 * Codeman's repository, and run only when its content is the one below. See
 * docs/operator/credentials.md#the-setup-script.
 */

const PATH = "src/operator/google-setup.sh";
/** What pins the script. The page above says how to change it, and a test compares both. */
export const SETUP_COMMIT = "0000000000000000000000000000000000000000";
export const SETUP_SHA256 = "67f6319a8127af64706636b7e69155cae2897539279dccd574f7fb12514430af";
/** The name that the script has in Cloud Shell. */
const FILE = "codeman-operator.sh";

export interface Setup {
  /** What an owner of the project pastes in Cloud Shell, on one line. It has nothing secret. */
  readonly command: string;
  /** Where the script is read before that. */
  readonly source: string;
}

/** The setup of a project, for a public key as `publicPoint` gives it. */
export function setupOf(project: string, point: string): Setup {
  for (const value of [project, point]) {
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
      `bash ${FILE} ${project} ${point}`,
    ].join(" && "),
    source: fileAddress(PATH, SETUP_COMMIT),
  };
}
