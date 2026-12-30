import { type LogEntry, RECENT_LINES } from "../log.ts";
import { shownText } from "../sentences.ts";
import type { Command } from "./command.ts";
import { Problem } from "./problem.ts";

const USUAL_LINES = 20;

export const LOG: Command = {
  name: "log",
  summary: "Show what the broker did, the latest line last",
  usage: [
    ["codeman log", `The last ${USUAL_LINES} lines. Needs no password`],
    ["codeman log --lines <number>", `As many as you say, up to ${RECENT_LINES}`],
  ],
  options: { lines: { type: "string" } },
  run: async ({ session, options }) => {
    const { lines: asked = String(USUAL_LINES) } = options;
    const most = /^\d{1,3}$/.test(String(asked)) ? Number(asked) : 0;
    if (most < 1 || most > RECENT_LINES) {
      throw new Problem("usage", `--lines takes a number from 1 to ${RECENT_LINES}.`);
    }
    const { lines } = await session.result<{ lines: LogEntry[] }>("log");
    // The broker gives the last one first.
    const latest = lines.slice(0, most).reverse();
    return {
      result: { lines: latest },
      text: latest.length > 0 ? latest.map(lineOf).join("\n") : "The log is empty.",
    };
  },
};

function lineOf(entry: LogEntry): string {
  const { time, event, operation, target, outcome, code, method, count } = entry;
  const what = event === "operation" ? (operation ?? event) : event;
  // The line that a confirmed operation leaves as it starts has no outcome.
  const how = outcome ?? (event === "operation" ? "started" : undefined);
  const parts = [
    localTime(time),
    what,
    target,
    how,
    code && `(${code})`,
    method && `by ${method}`,
    count && `and ${count} more like it`,
  ];
  return shownText(parts.filter((part) => part !== undefined && part !== 0).join("  "));
}

function localTime(time: string): string {
  const date = new Date(time);
  const two = (number: number) => String(number).padStart(2, "0");
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join("-");
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(":")}`;
}
