import type { Readable, Writable } from "node:stream";
import type { Launch } from "../launch.ts";
import {
  type AnswerBody,
  answerLine,
  LineReader,
  MAX_LINE_BYTES,
  readMessage,
} from "../messages.ts";
import { Refusal, refusalFrom } from "../refusal.ts";
import { Keeper } from "./keeper.ts";

/**
 * The child process of the Mac app, which stands between its window and the broker. They exchange
 * JSON lines on the standard input and output. See docs/operator/mac-app.md#the-apps-child-process.
 */

/** Serves the app until the input ends. When this is done, no broker of it runs. */
export async function serveApp(launch: Launch, input: Readable, output: Writable): Promise<void> {
  // Once the app is gone, nobody reads.
  output.on("error", () => {});
  const keeper = new Keeper(launch, (state) => {
    output.write(`${JSON.stringify({ v: 1, state })}\n`);
  });
  const answer = async (line: Buffer) => {
    const message = readMessage(line);
    let body: AnswerBody;
    try {
      if (message.kind === "bad") throw new Refusal("bad-message", message.why);
      // What needs a proof comes with the screens that ask for it.
      if (message.kind !== "operation" || message.op !== "vault.lock") {
        throw new Refusal("unknown-operation", "The app cannot ask for that.");
      }
      await keeper.lock();
      body = { result: {} };
    } catch (error) {
      const { code, message: text } = refusalFrom(error);
      body = { error: { code, message: text } };
    }
    output.write(answerLine(message.id, body));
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
  await keeper.end();
  await running;
}
