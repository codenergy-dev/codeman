import { shownText } from "../sentences.ts";
import { type ServiceName, TITLES } from "../service-names.ts";
import { INVISIBLE } from "../untrusted.ts";
import { bullets, sections } from "./output.ts";
import { Problem } from "./problem.ts";
import type { Session } from "./session.ts";

/** What the broker answers about the services. See docs/operator/credentials.md#connecting. */

export type Verb = "connect" | "replace";

/** What the person does next, outside Codeman. */
export interface Advice {
  readonly code: string;
  readonly text: string;
  /** What does it, when it is a command to paste in a shell, and where its script is read. */
  readonly command?: string;
  readonly source?: string;
}

/** A command to copy, on a line of its own. It is shown as it is or not at all. */
export function copied(command: string): string {
  if (command.search(INVISIBLE) !== -1) {
    throw new Problem("failed", "The command has characters that nobody would see.");
  }
  return command;
}

/** Each advice, and after it the address of its script and its command. */
export function adviceText(advice: readonly Advice[]): string {
  const plain = advice.filter(({ command }) => command === undefined);
  return sections(
    bullets(plain.map(({ text }) => text)),
    ...advice.flatMap(({ text, command, source }) =>
      command === undefined
        ? []
        : [bullets([text]), `    ${shownText(source ?? "")}`, copied(command)],
    ),
  );
}

/** Text that the service gave, and that anyone may have written. `--json` keeps the mark. */
interface Untrusted {
  readonly untrusted: string;
}

export interface Check {
  readonly service: ServiceName;
  readonly state: "missing" | "unfinished" | "waiting" | "connected" | "refused" | "unreachable";
  readonly checked: string;
  readonly problem?: string;
  readonly account?: Untrusted;
  readonly organizations?: readonly Untrusted[];
  readonly permission?: string;
  readonly "client-id"?: string;
  readonly install?: string;
  readonly attempt?: { readonly state: "waiting" | "failed"; readonly problem?: string };
}

export function checkOf(session: Session, service: ServiceName): Promise<Check> {
  return session.result<Check>("service.check", { service });
}

/** Whether the vault holds a credential of the service, whatever the service says of it. */
export function isConnected({ state }: Check): boolean {
  return state === "connected" || state === "refused" || state === "unreachable";
}

/** Says it before the person looks for a key or a password, and not after. The broker checks it again. */
export function refuseWrongVerb(found: Check, verb: Verb): void {
  const { service } = found;
  if (isConnected(found) === (verb === "replace")) return;
  throw new Problem(
    "failed",
    verb === "connect"
      ? `${TITLES[service]} is connected already. To change its key, add --replace.`
      : `${TITLES[service]} is not connected, so there is nothing to replace. Leave --replace out.`,
  );
}
