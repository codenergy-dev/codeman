import type { Setup } from "../google-setup.ts";
import { shownText } from "../sentences.ts";
import { INVISIBLE } from "../untrusted.ts";
import type { Invocation, Outcome } from "./command.ts";
import { bullets, indented, sections } from "./output.ts";
import { Problem } from "./problem.ts";
import { type Advice, checkOf, refuseWrongVerb, type Verb } from "./services.ts";

/** Reaching Google Cloud with a key of the vault's own: a command to run, then its number. */

const PROJECT_NUMBER = /^(?:PROJECT_NUMBER=)?([1-9]\d{5,19})$/;

/**
 * Makes the key and gives the command that runs the setup script. For a person, it then goes on to
 * the number.
 */
export async function prepare(invocation: Invocation, verb: Verb): Promise<Outcome> {
  const { session, json, print, options } = invocation;
  const { project } = options;
  if (project === undefined) {
    throw new Problem("usage", "Say which Google Cloud project, with --project <ID>.");
  }
  const { person, style } = session;
  await session.open();
  refuseWrongVerb(await checkOf(session, "google"), verb);
  const { command, source, advice } = await session.confirm<Setup & { advice: Advice[] }>(
    `service.${verb}`,
    { service: "google", how: "script", project },
  );
  // It is copied as it is, so it is shown as it is or not at all.
  if (command.search(INVISIBLE) !== -1) {
    throw new Problem("failed", "The command has characters that nobody would see.");
  }
  const result = { service: "google", command, source, advice };
  if (json) return { result, text: "" };
  const said = (code: string) =>
    indented(shownText(advice.find((one) => one.code === code)?.text ?? ""));
  person.write(
    `\n${sections(
      `${style.title("What the script does")}\n${said("about-google-script")}`,
      `${style.title("Read it first")}\n${said("read-google-script")}`,
      `  ${shownText(source)}`,
      `${style.title("Then run this command")}\n${said("run-google-script")}`,
    )}\n\n`,
  );
  print(command);
  person.write("\n");
  const later = `codeman connect google --project-number <number>${verb === "replace" ? " --replace" : ""}`;
  for (;;) {
    const typed = await person.line("Project number, or Enter to finish later: ");
    if (typed === "") {
      return { result, text: `Once the script ran, finish with: ${later}` };
    }
    const number = PROJECT_NUMBER.exec(typed)?.[1];
    if (number) return finish(invocation, verb, number);
    person.write("That is not a project number, which has only digits.\n");
  }
}

/** Puts the key in use, once Google accepts it. */
export async function finish(
  { session }: Invocation,
  verb: Verb,
  number: string,
): Promise<Outcome> {
  if (!PROJECT_NUMBER.test(number)) {
    throw new Problem("usage", "--project-number takes the number that the script printed.");
  }
  session.needPerson();
  await session.open();
  refuseWrongVerb(await checkOf(session, "google"), verb);
  const { project, advice } = await session.confirm<{ project: string; advice: Advice[] }>(
    `service.${verb}`,
    { service: "google", how: "finish", "project-number": number },
  );
  return {
    result: { service: "google", project, advice },
    text: sections(
      `Google Cloud is connected, to the project ${shownText(project)}.`,
      bullets(advice.map(({ text }) => text)),
    ),
  };
}
