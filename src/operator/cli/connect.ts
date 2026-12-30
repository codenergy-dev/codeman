import { sentenceOf, shownText } from "../sentences.ts";
import { SERVICES, type ServiceName, TITLES } from "../service-names.ts";
import type { Command, Invocation, Outcome } from "./command.ts";
import { signIn } from "./github.ts";
import { finish, prepare } from "./google.ts";
import { bullets, sections, table } from "./output.ts";
import { Problem } from "./problem.ts";
import {
  type Advice,
  adviceText,
  type Check,
  checkOf,
  refuseWrongVerb,
  type Verb,
} from "./services.ts";

/** Connecting the services. See docs/operator/credentials.md#connecting. */

/** The options that say what to connect, by service. */
const OPTIONS_OF: Readonly<Record<ServiceName, readonly string[]>> = {
  github: ["owner", "kind", "pool", "client-id"],
  google: ["project", "project-number"],
  openrouter: [],
  runpod: [],
  salad: ["organization"],
};

/** What the vault holds as a key. The broker checks it too, and does not explain it. */
const KEY = /^[\x21-\x7e]{24,500}$/;

const STATES: Readonly<Record<Check["state"], string>> = {
  missing: "not connected",
  unfinished: "not finished",
  waiting: "waiting for you in the browser",
  connected: "connected",
  refused: "connected, but the service refuses the credential",
  unreachable: "connected, but the service did not answer",
};

export const CONNECT: Command = {
  name: "connect",
  summary: "Connect a service, or check, replace or disconnect it",
  usage: [
    ["codeman connect --check", "How each service is"],
    ["codeman connect <service> --check", "How one service is"],
    ["codeman connect github --owner <name>", "Register the operator App, once"],
    ["codeman connect github", "Sign in to that App, in the browser"],
    ["codeman connect github --client-id <ID>", "Sign in to another computer's App, with a code"],
    ["codeman connect google --project <ID>", "Make a key, and give the command for Cloud Shell"],
    ["codeman connect google --project-number <number>", "Finish, once the script ran"],
    ["codeman connect openrouter", "Give a read-only management key"],
    ["codeman connect runpod", "Give a key with the Read Only permission"],
    ["codeman connect salad --organization <name>", "Give the key of a Salad user"],
    ["codeman connect <service> … --replace", "Change what is connected"],
    ["codeman connect <service> --disconnect", "Forget it, and say what to revoke"],
  ],
  remarks: [
    `The services are ${SERVICES.join(", ")}.`,
    "With --owner: --kind user when a user owns the App and not an organization, and --pool when several organizations share it.",
    "A new sign-in to GitHub revokes the earlier one first.",
    "Codeman asks for each key in the terminal. No option takes one.",
  ],
  options: {
    check: { type: "boolean" },
    replace: { type: "boolean" },
    disconnect: { type: "boolean" },
    pool: { type: "boolean" },
    ...Object.fromEntries(
      ["owner", "kind", "client-id", "project", "project-number", "organization"].map((name) => [
        name,
        { type: "string" } as const,
      ]),
    ),
  },
  words: SERVICES,
  run: async (invocation) => {
    const { session, words, options } = invocation;
    const service = words[0] as ServiceName | undefined;
    const chosen = (["check", "replace", "disconnect"] as const).filter((name) => options[name]);
    if (chosen.length > 1) {
      throw new Problem("usage", "Take one of --check, --replace and --disconnect.");
    }
    const [what] = chosen;
    const allowed = service && what !== "check" && what !== "disconnect" ? OPTIONS_OF[service] : [];
    const about = Object.values(OPTIONS_OF).flat();
    if (about.some((name) => options[name] !== undefined && !allowed.includes(name))) {
      throw new Problem("usage", "One of these options is not for that service or that action.");
    }
    if (what === "check") return check(invocation, service ? [service] : SERVICES);
    if (!service) throw new Problem("usage", "Say which service.");
    if (what === "disconnect") {
      const { advice } = await session.confirm<{ advice: Advice[] }>("service.disconnect", {
        service,
      });
      return ended(service, `${TITLES[service]} is disconnected.`, advice);
    }
    const verb: Verb = what ?? "connect";
    if (service === "github") return signIn(invocation, verb);
    if (service === "google") {
      return options["project-number"] === undefined
        ? prepare(invocation, verb)
        : finish(invocation, verb, String(options["project-number"]));
    }
    return withKey(invocation, service, verb);
  },
};

async function check({ session }: Invocation, services: readonly ServiceName[]): Promise<Outcome> {
  await session.open();
  // One after the other: each connection has a limit of messages, and the order stays.
  const checks: Check[] = [];
  for (const service of services) checks.push(await checkOf(session, service));
  return { result: { services: checks }, text: checks.map(checkText).join("\n\n") };
}

export function checkText(found: Check): string {
  const { service, state, account, organizations, permission, problem, attempt } = found;
  const client = found["client-id"];
  const rows: [string, string][] = [["State", STATES[state]]];
  // Names that the service gave: anyone may have chosen them.
  if (account)
    rows.push([service === "google" ? "Project" : "Account", shownText(account.untrusted)]);
  if (organizations) {
    const names = organizations.map(({ untrusted }) => shownText(untrusted));
    rows.push(["Organizations", names.join(", ") || "none: install the App on each"]);
  }
  if (permission) rows.push(["Permission", shownText(permission)]);
  if (client) rows.push(["Client ID", shownText(client)]);
  if (found.install) rows.push(["Install it at", shownText(found.install)]);
  if (problem) rows.push(["Problem", shownText(problem)]);
  if (attempt?.problem) rows.push(["Last attempt", shownText(attempt.problem)]);
  return `${TITLES[service]}\n${table(rows)}`;
}

/** A provider's key, which is read only from the terminal, after what the person must know. */
async function withKey(
  { session, options }: Invocation,
  service: ServiceName,
  verb: Verb,
): Promise<Outcome> {
  const { organization } = options;
  if (service === "salad" && organization === undefined) {
    throw new Problem("usage", "Say which Salad organization, with --organization <name>.");
  }
  const { person, style } = session;
  await session.open();
  refuseWrongVerb(await checkOf(session, service), verb);
  const args = { service, ...(organization === undefined ? {} : { organization }) };
  const { title, before = [] } = sentenceOf({ operation: `service.${verb}`, args });
  person.write(`\n${style.title(title.en)}\n${bullets(before.map(({ en }) => en))}\n\n`);
  let key = "";
  while (!KEY.test(key)) {
    if (key !== "")
      person.write("That is not a whole key: it is too short, or has a space. Try again.\n");
    key = (await person.secret("Key: ")).trim();
  }
  const { advice } = await session.confirm<{ advice: Advice[] }>(`service.${verb}`, {
    ...args,
    key,
  });
  const done = verb === "connect" ? "is connected" : "has the new key";
  return ended(service, `${TITLES[service]} ${done}.`, advice);
}

function ended(service: ServiceName, text: string, advice: readonly Advice[]): Outcome {
  return {
    result: { service, advice },
    text: sections(text, adviceText(advice)),
  };
}
