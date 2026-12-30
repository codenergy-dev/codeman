import { shownText } from "../sentences.ts";
import type { Command } from "./command.ts";
import type { Home } from "./home.ts";
import { bullets, sections, table } from "./output.ts";
import { type Status, unusable } from "./session.ts";

const METHODS: Readonly<Record<string, string>> = {
  password: "its password",
  "touch-id": "Touch ID, in the Mac app",
};

const STATES: Readonly<Record<Status["state"], string>> = {
  missing: "there is none yet",
  locked: "locked",
  unlocked: "unlocked, until 15 minutes after your last confirmation",
  unusable: "its file cannot be used",
};

/** What the person can do next. */
function nextStep({ state, problem = "" }: Status, home: Home): string {
  if (state === "missing") return home.create;
  if (state === "locked") return home.unlock;
  return state === "unlocked" ? home.unlocked : unusable(problem, home);
}

export const STATUS: Command = {
  name: "status",
  summary: "Say whether the vault exists, and whether it is locked",
  usage: [["codeman status", "Needs no password"]],
  run: async ({ session }) => {
    const status = await session.status();
    const { state, methods, dumps } = status;
    const { home } = session.system;
    const opens = methods?.map((method) => METHODS[method] ?? shownText(method)).join(", or ");
    return {
      result: { ...status, home: home.name },
      text: sections(
        table([
          ["Vault", STATES[state]],
          ["It is of", home.owner],
          ...(opens ? [["Opens with", opens] as const] : []),
        ]),
        dumps
          ? bullets([
              "This system gives the memory of a program that crashes to another program, so a crash of the broker could leave a credential on the disk.",
            ])
          : undefined,
        nextStep(status, home),
      ),
    };
  },
};
