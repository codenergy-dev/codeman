import { shownText } from "../sentences.ts";
import type { Invocation, Outcome } from "./command.ts";
import { bullets, sections } from "./output.ts";
import { Problem } from "./problem.ts";
import { type Advice, type Check, checkOf, isConnected, type Verb } from "./services.ts";
import type { Session } from "./session.ts";

/** Registering the operator App and signing in to it, both in the person's browser. */

interface Started {
  readonly address: string;
  readonly until: string;
  readonly code?: string;
  readonly advice: readonly Advice[];
}

const POLL_MS = 2000;
/** The only addresses that are shown and opened: GitHub's, and the broker's own page. */
const ADDRESSES = [
  /^https:\/\/github\.com\/login\/(?:oauth\/authorize\?[\w.~%&=+-]+|device)$/,
  /^http:\/\/127\.0\.0\.1:\d{1,5}\/github\/start\?once=[\w-]+$/,
];
/** What to know once signed in. The other advice is about the address, so it comes with it. */
const AFTER = ["check-account", "turn-off-device-flow"];

export async function signIn({ session, options }: Invocation, verb: Verb): Promise<Outcome> {
  const { owner, kind = "organization", pool = false } = options;
  const client = options["client-id"];
  if (owner === undefined && (options.kind !== undefined || options.pool)) {
    throw new Problem("usage", "--kind and --pool go with --owner <name>.");
  }
  if (owner !== undefined && (client !== undefined || verb === "replace")) {
    throw new Problem("usage", "--owner registers a new App: leave the other options out.");
  }
  if (kind !== "organization" && kind !== "user") {
    throw new Problem("usage", "--kind takes organization or user.");
  }
  session.needPerson();
  await session.open();
  const found = await checkOf(session, "github");
  if (owner === undefined) refuseSignIn(found, verb, client !== undefined);
  const how =
    owner !== undefined
      ? { how: "register", owner, kind, pool }
      : client !== undefined
        ? { how: "code", "client-id": client }
        : { how: "sign-in" };
  const started = await session.confirm<Started>(`service.${verb}`, { service: "github", ...how });
  showAddress(session, started);
  const check = await returned(session);
  const advice = started.advice.filter(({ code }) => AFTER.includes(code));
  const result = { service: "github", advice, check };
  if (owner !== undefined) {
    return {
      result,
      text: sections(
        "The operator App is registered on GitHub.",
        bullets([
          "Install it on each organization, on the repositories that use Codeman. The browser is on that page.",
          "Then sign in with `codeman connect github`.",
        ]),
      ),
    };
  }
  if (check.state !== "connected") {
    throw new Problem("failed", check.problem ? shownText(check.problem) : "The sign-in failed.");
  }
  const { account, organizations = [] } = check;
  const names = organizations.map(({ untrusted }) => shownText(untrusted));
  return {
    result,
    text: sections(
      `GitHub is connected, as ${shownText(account?.untrusted ?? "an account it did not name")}.`,
      bullets([
        "Check that this account is yours. If it is another, disconnect it with `codeman connect github --disconnect`.",
        names.length > 0
          ? `It sees the App on: ${names.join(", ")}.`
          : "It sees the App on no organization yet: install the App on each.",
        ...advice.filter(({ code }) => code !== "check-account").map(({ text }) => text),
      ]),
    ),
  };
}

/** Says before the password what the broker would refuse after it. */
function refuseSignIn(found: Check, verb: Verb, withCode: boolean): void {
  if (isConnected(found) && verb === "connect") {
    throw new Problem(
      "failed",
      "GitHub is connected already. To sign in again, add --replace: it revokes the earlier sign-in first.",
    );
  }
  if (!isConnected(found) && verb === "replace") {
    throw new Problem("failed", "GitHub is not connected. Leave --replace out.");
  }
  if (found["client-id"] === undefined && !withCode) {
    throw new Problem(
      "failed",
      "This vault has no operator App yet. Register one with: codeman connect github --owner <organization>. If another computer has one, sign in to it with: codeman connect github --client-id <ID>",
    );
  }
}

function showAddress(session: Session, { address, code, advice }: Started): void {
  if (!ADDRESSES.some((known) => known.test(address))) {
    throw new Problem("failed", "The broker gave an address that is not GitHub's or its own.");
  }
  const { person, style, system } = session;
  const steps = advice.filter((one) => !AFTER.includes(one.code)).map(({ text }) => text);
  const opens = system.openAddress(address);
  person.write(
    `\n${sections(
      bullets(steps),
      code && `  Code: ${style.title(shownText(code))}`,
      opens
        ? "Your browser opens this address. If it does not, open it yourself, on this computer:"
        : "Open this address in a browser, on this computer:",
      `  ${address}`,
      "Waiting for you there, for up to 10 minutes. Ctrl+C stops the waiting, and not the sign-in.",
    )}\n`,
  );
}

/** How GitHub is, once the attempt in the browser ended. */
async function returned(session: Session): Promise<Check> {
  for (;;) {
    await session.system.pause(POLL_MS);
    const { state, attempt } = await checkOf(session, "github");
    if (attempt?.state === "failed") {
      throw new Problem("failed", shownText(attempt.problem ?? "It failed in the browser."));
    }
    if (state === "waiting" || attempt) continue;
    // That one may have begun before the attempt ended, and have asked with the earlier sign-in.
    return checkOf(session, "github");
  }
}
