import { type ChildProcess, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";

/**
 * A family's generator server, as the supervisor reaches it: over its Unix socket, which only the
 * gateway's user can open (docs/inference/generator-server.md#security).
 */
export interface FamilyProcess {
  family: string;
  /** Sends a request to the server; the answer's body is read by the caller. */
  request(
    method: string,
    path: string,
    body?: string | undefined,
    signal?: AbortSignal | undefined,
  ): Promise<IncomingMessage>;
  /** Settles with why the process ended, whether stopped or not. */
  exited: Promise<string>;
  /** Stops it with SIGTERM, then SIGKILL, and waits for its end. */
  stop(): Promise<void>;
}

/** Starts a family's server; resolves once its `/health` answers. */
export type Launch = (family: string) => Promise<FamilyProcess>;

/** A request to a server on a Unix socket. */
export function socketRequest(
  socketPath: string,
  method: string,
  path: string,
  body?: string | undefined,
  signal?: AbortSignal | undefined,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      socketPath,
      path,
      method,
      headers: {
        Host: "localhost",
        ...(body === undefined
          ? {}
          : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
      },
      ...(signal ? { signal } : {}),
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

/** A JSON answer of a server, read whole. */
export async function readJson(
  response: IncomingMessage,
): Promise<{ status: number; value: unknown }> {
  const chunks: Buffer[] = [];
  for await (const chunk of response as AsyncIterable<Buffer>) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = text;
  }
  return { status: response.statusCode ?? 502, value };
}

/** What starts a family's server. */
export interface FamilyCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** The Unix socket it listens on, which `args` names. */
  socket: string;
}

/** How long a server has to answer `/health` after it starts: it imports only its own code. */
const START_MS = 120_000;
/** Lines of a server's output kept for the reason of its end. */
const KEPT_LINES = 40;

/**
 * Starts a family's server, its output in the pod's log, in its own process group, and waits
 * for its `/health`. Rejects with its last lines when it exits first or does not answer in time.
 */
export async function startFamily(
  family: string,
  command: FamilyCommand,
  options: {
    log: (message: string) => void;
    startMs?: number;
    wait?: (ms: number) => Promise<void>;
  },
): Promise<FamilyProcess> {
  await rm(command.socket, { force: true });
  const child: ChildProcess = spawn(command.command, command.args, {
    env: command.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let lines: string[] = [];
  const keep = (stream: NodeJS.ReadableStream | null) => {
    let rest = "";
    stream?.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      const parts = (rest + chunk.toString("utf8")).split("\n");
      rest = parts.pop() ?? "";
      lines.push(...parts);
      if (lines.length > KEPT_LINES) lines = lines.slice(-KEPT_LINES);
    });
  };
  keep(child.stdout);
  keep(child.stderr);
  let stopping = false;
  const exited = new Promise<string>((resolve) => {
    child.once("error", (error) => resolve(`it could not start: ${error.message}`));
    child.once("exit", (code, signal) => {
      // Its last lines may still be on their way through the pipes.
      setTimeout(() => {
        const last = lines
          .filter((line) => line.trim() !== "")
          .slice(-3)
          .join(" / ");
        resolve(
          `${stopping ? "it was stopped" : `it exited with ${signal ?? `code ${code}`}`}${last ? `: ${last}` : ""}`,
        );
      }, 200);
    });
  });
  let ended: string | undefined;
  void exited.then((reason) => {
    ended = reason;
  });
  const group = (signal: NodeJS.Signals) => {
    try {
      process.kill(-(child.pid as number), signal);
    } catch {
      child.kill(signal);
    }
  };
  const process_: FamilyProcess = {
    family,
    request: (method, path, body, signal) =>
      socketRequest(command.socket, method, path, body, signal),
    exited,
    stop: async () => {
      if (ended !== undefined || !child.pid) return;
      stopping = true;
      group("SIGTERM");
      const killed = setTimeout(() => group("SIGKILL"), 30_000);
      await exited;
      clearTimeout(killed);
      // What is left of its group, such as FFmpeg, still holds memory.
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        // The whole group is gone.
      }
    },
  };
  const wait = options.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  const deadline = Date.now() + (options.startMs ?? START_MS);
  for (;;) {
    if (ended !== undefined) throw new Error(`The ${family} generator server stopped: ${ended}`);
    const healthy = await process_
      .request("GET", "/health")
      .then(async (response) => (await readJson(response)).status === 200)
      .catch(() => false);
    if (healthy) {
      options.log(`The ${family} generator server is up.`);
      return process_;
    }
    if (Date.now() >= deadline) {
      await process_.stop();
      throw new Error(
        `The ${family} generator server did not answer within ${(options.startMs ?? START_MS) / 1000} s.`,
      );
    }
    await wait(250);
  }
}
