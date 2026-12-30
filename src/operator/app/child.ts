import type { Readable, Writable } from "node:stream";
import { hasExactly } from "../canonical.ts";
import { type Kdf, newKdf } from "../kdf.ts";
import type { Launch } from "../launch.ts";
import { LineReader, MAX_LINE_BYTES, PROTOCOL, readMessage } from "../messages.ts";
import { Refusal, refusalFrom } from "../refusal.ts";
import { Checkup, type Progress } from "./checkup.ts";
import { connected, Desk } from "./desk.ts";
import { Keeper } from "./keeper.ts";
import { type AnswerCode, AppProblem } from "./problems.ts";

/**
 * The child process of the Mac app, which stands between its window and the broker. They exchange
 * JSON lines on the standard input and output. See docs/operator/mac-app.md#the-apps-child-process.
 */

type Body =
  | { readonly result: object }
  | { readonly request: string }
  | { readonly error: { code: AnswerCode; message: string; wait?: number } };

/** What the window may ask for, with exactly these arguments. */
const OPERATIONS: Readonly<Record<string, Readonly<Record<string, "string" | "boolean">>>> = {
  "vault.lock": {},
  "vault.create": { password: "string", "accepts-short": "boolean" },
  "vault.unlock": {},
  "vault.change-password": { password: "string", "accepts-short": "boolean" },
  "vault.reset": {},
  confirm: { request: "string", password: "string" },
  again: {},
  cancel: {},
  "doctor.check": {},
  "doctor.stop": {},
};
/** What waits for nothing, and nothing waits for. */
const AT_ONCE: readonly string[] = ["vault.lock", "doctor.check", "doctor.stop"];

/** Serves the app until the input ends. When this is done, no broker of it runs. */
export async function serveApp(
  launch: Launch,
  input: Readable,
  output: Writable,
  kdf: () => Kdf = newKdf,
): Promise<void> {
  // Once the app is gone, nobody reads.
  output.on("error", () => {});
  const send = (message: object) =>
    output.write(`${JSON.stringify({ v: PROTOCOL, ...message })}\n`);
  const keeper = new Keeper(launch, (state) => send({ state }));
  const desk = new Desk(launch.place, kdf);
  const checkup = new Checkup({ connect: () => connected(launch.place) });

  const run = async (
    op: string,
    args: Record<string, unknown>,
    progress: (progress: Progress) => void,
  ): Promise<Body> => {
    const form = Object.hasOwn(OPERATIONS, op) ? OPERATIONS[op] : undefined;
    if (!form) throw new Refusal("unknown-operation", "The app cannot ask for that.");
    const isRight = Object.entries(form).every(([name, type]) => typeof args[name] === type);
    if (!hasExactly(args, Object.keys(form)) || !isRight) {
      throw new Refusal("bad-message", "The app asked for that in another form.");
    }
    const {
      password,
      request,
      "accepts-short": short,
    } = args as {
      password: string;
      request: string;
      "accepts-short": boolean;
    };
    switch (op) {
      case "vault.lock":
        await keeper.lock();
        return { result: {} };
      case "vault.create":
        return { result: await desk.create(password, short) };
      case "vault.reset":
        return { result: await desk.reset() };
      case "vault.unlock":
        return { request: await desk.unlock() };
      case "vault.change-password":
        return { request: await desk.changePassword(password, short) };
      case "confirm":
        return { result: await desk.confirm(request, password) };
      case "again":
        return { request: await desk.again() };
      case "doctor.check":
        return { result: await checkup.run(progress) };
      case "doctor.stop":
        await checkup.stop();
        return { result: {} };
      default:
        desk.cancel();
        return { result: {} };
    }
  };

  /** What went before, but what is done at once. */
  let before: Promise<unknown> = Promise.resolve();
  const answer = async (line: Buffer) => {
    const message = readMessage(line);
    // It may hold a password. What was read from it cannot be erased.
    line.fill(0);
    let body: Body;
    try {
      if (message.kind === "bad") throw new Refusal("bad-message", message.why);
      if (message.kind !== "operation") {
        throw new Refusal("unknown-operation", "The app cannot ask for that.");
      }
      const { op, args } = message;
      const isAtOnce = AT_ONCE.includes(op);
      const start = () => run(op, args, (progress) => send({ id: message.id, progress }));
      const work = isAtOnce ? start() : before.then(start);
      if (!isAtOnce) before = work.catch(() => {});
      body = await work;
    } catch (error) {
      const { code, message: text } = error instanceof AppProblem ? error : refusalFrom(error);
      const mayWait = code === "not-confirmed" || code === "slow-down";
      const wait = mayWait ? await desk.wait() : 0;
      body = { error: { code, message: text, ...(wait > 0 && { wait }) } };
    }
    send({ id: message.id, ...body });
  };

  const lines = new LineReader(MAX_LINE_BYTES);
  const left = new Promise<void>((resolve) => {
    const end = () => resolve();
    input.on("end", end).on("close", end).on("error", end);
    input.on("data", (chunk: Buffer) => {
      const read = lines.push(chunk);
      for (const line of read.lines) void answer(line);
      // The app never does this, so what comes after cannot be trusted.
      if (read.tooLong) end();
    });
  });
  const running = keeper.run();
  await left;
  desk.cancel();
  await checkup.stop();
  await keeper.end();
  await running;
}
