import { shownText } from "../sentences.ts";
import type { Command } from "./command.ts";
import { bullets, sections, table } from "./output.ts";
import { type Status, unusable } from "./session.ts";

const METHODS: Readonly<Record<string, string>> = {
  password: "its password",
  "touch-id": "Touch ID, in the Mac app",
};

/** What each state is, and what the person can do next. */
const STATES: Readonly<Record<Status["state"], readonly [is: string, next: string]>> = {
  missing: ["there is none yet", "Create it with: codeman vault create"],
  locked: ["locked", "Unlock it with: codeman vault unlock"],
  unlocked: [
    "unlocked, until 15 minutes after your last confirmation",
    "See your services with: codeman connect --check",
  ],
  unusable: ["its file cannot be used", ""],
};

export const STATUS: Command = {
  name: "status",
  summary: "Say whether the vault exists, and whether it is locked",
  usage: [["codeman status", "Needs no password"]],
  run: async ({ session }) => {
    const status = await session.status();
    const { state, methods, problem = "", dumps } = status;
    const [is, next] = STATES[state];
    const opens = methods?.map((method) => METHODS[method] ?? shownText(method)).join(", or ");
    return {
      result: status,
      text: sections(
        table([["Vault", is], ...(opens ? [["Opens with", opens] as const] : [])]),
        dumps
          ? bullets([
              "This system gives the memory of a program that crashes to another program, so a crash of the broker could leave a credential on the disk.",
            ])
          : undefined,
        state === "unusable" ? unusable(problem) : next,
      ),
    };
  },
};
