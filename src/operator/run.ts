import { fstatSync } from "node:fs";
import { rootCertificates, setDefaultCACertificates } from "node:tls";
import { Broker } from "./broker.ts";
import { systemClock } from "./clock.ts";
import { placeCode, systemCode, VaultError } from "./errors.ts";
import { type Launch, nodeOptions } from "./launch.ts";
import { Log } from "./log.ts";
import type { Operation } from "./operations.ts";
import { ensureDirectory } from "./place.ts";
import { checkProcess, checkTied } from "./self-check.ts";
import { AnotherBroker, type OwnSocket, ownSocket, SocketServer } from "./socket.ts";
import { removeLeftovers } from "./storage.ts";

const TICK_MS = 1000;

/**
 * Turns this process into the broker, until it locks. A check that fails ends the process with a
 * reason, one line of JSON on the standard error, before anything listens.
 */
export async function runBroker(launch: Launch, operations: readonly Operation[]): Promise<void> {
  let own: OwnSocket | undefined;
  let log: Log | undefined;
  const leave = (code: number): never => {
    try {
      own?.remove();
    } catch {
      // The next broker removes it.
    }
    process.exit(code);
  };
  // Node.js would print the message and the stack, which may quote a credential.
  process.setUncaughtExceptionCaptureCallback((error) => {
    const code = systemCode(error);
    log?.write({
      event: "end",
      outcome: "failed",
      // Only codes of the system, shorter than a piece of a credential, and of Node.js: any other
      // may be text from anywhere.
      code: /^E[A-Z0-9]{1,14}$|^ERR(?:_[A-Z0-9]{1,15}){1,8}$/.test(code) ? code : "uncaught",
    });
    leave(1);
  });

  try {
    // Files are the user's alone from the moment they exist.
    process.umask(0o077);
    checkProcess(
      process.env,
      { options: process.execArgv, args: process.argv.slice(2) },
      { options: nodeOptions(launch), args: launch.args },
    );
    if (launch.tied) checkTied(fstatSync(0));
    setDefaultCACertificates(rootCertificates);
    const { place } = launch;
    for (const directory of [place.directory, place.run, place.log]) ensureDirectory(directory);

    const ownLog = new Log(place, systemClock);
    const sockets = new SocketServer(systemClock, launch.tied);
    const broker = new Broker({
      place,
      operations,
      clock: systemClock,
      log: ownLog,
      ownsSocket: () => own?.isOwn() ?? false,
      end: () => void sockets.close().finally(() => leave(0)),
      ...(launch.tied ? { changed: tellStarter } : {}),
    });
    sockets.serve(broker);
    if (launch.tied) whenStarterEnds(() => broker.lock("app"));
    own = await ownSocket(place, sockets.server);
    log = ownLog;
    // Only now: before, the file could be another broker's write.
    removeLeftovers(place);
    log.write({ event: "start" });
    if (launch.tied) tellStarter();
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      process.on(signal, () => broker.lock("signal"));
    }
    setInterval(() => {
      broker.tick();
      sockets.tick();
    }, TICK_MS);
  } catch (error) {
    // The other broker serves the caller, so there is nothing to say.
    if (error instanceof AnotherBroker) leave(0);
    const message =
      error instanceof VaultError ? error.message : `The broker failed (${systemCode(error)}).`;
    process.stderr.write(`${JSON.stringify({ code: placeCode(error), message })}\n`, () =>
      leave(1),
    );
  }
}

/** Says to the program that started this one that it listens, or that the vault changed. */
function tellStarter(): void {
  process.stdout.write("\n");
}

/** Calls back once the pipe from the program that started this one closes. */
function whenStarterEnds(end: () => void): void {
  // It may be gone already, and then there is nobody to tell anything.
  process.stdout.on("error", () => {});
  process.stdin.on("error", end).on("close", end).on("end", end);
  // Nothing is said through it. It is read only to see its end.
  process.stdin.resume();
}
