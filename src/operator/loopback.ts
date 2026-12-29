import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeBase64url } from "./base64url.ts";
import { drawn } from "./credential-formats.ts";
import { Refusal } from "./refusal.ts";

/**
 * Where GitHub sends the browser back to, on this computer. Every program of the computer can
 * reach it, so it answers one return, with the `state` that only GitHub was given, and nothing
 * else. See docs/operator/credentials.md#the-loopback-ports.
 */

/** In the App's registration too, so a change reaches only the Apps registered after it. */
export const RETURN_PORTS = [17653, 19653, 23653, 27653, 29653] as const;
const RETURN_PATH = "/github/return";
const START_PATH = "/github/start";
const CODE = /^[A-Za-z0-9_-]{1,200}$/;

export function returnAddress(port: number): string {
  return `http://127.0.0.1:${port}${RETURN_PATH}`;
}

/** 32 random bytes, for a `state`, a PKCE verifier or an address that works once. */
export function randomText(): string {
  return drawn(() => encodeBase64url(randomBytes(32)), String);
}

/** What the browser gets: a page, or another address to go to. */
export type Reply = { readonly page: string } | { readonly to: string };

export interface Returned {
  /** Undefined when GitHub sent none, as when the person cancels there. */
  readonly code: string | undefined;
  /** Answers the browser, which waits. */
  readonly reply: (reply: Reply) => void;
}

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; form-action https://github.com; base-uri 'none'; frame-ancestors 'none'",
  Connection: "close",
};

export class ReturnListener {
  readonly #server: Server;
  readonly #state: string;
  readonly #isOpen: () => boolean;
  readonly #origin: string;
  #start: { readonly once: string; readonly page: string } | undefined;
  #used = false;
  #resolve: (returned: Returned) => void = () => {};
  /** The one return that was accepted. */
  readonly returned: Promise<Returned>;

  private constructor(server: Server, state: string, isOpen: () => boolean) {
    this.#server = server;
    this.#state = state;
    this.#isOpen = isOpen;
    this.#origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    this.returned = new Promise((resolve) => {
      this.#resolve = resolve;
    });
    server.on("request", (request, response) => this.#handle(request, response));
  }

  /** Listens on the first port that is free, or throws with those that it tried. */
  static async open(
    ports: readonly number[],
    state: string,
    isOpen: () => boolean,
  ): Promise<ReturnListener> {
    for (const port of ports) {
      const server = createServer({
        maxHeaderSize: 16 * 1024,
        headersTimeout: 10_000,
        requestTimeout: 10_000,
      });
      server.maxConnections = 16;
      if (await listens(server, port)) return new ReturnListener(server, state, isOpen);
    }
    throw new Refusal(
      "failed",
      `GitHub could not send you back: other programs hold the ports ${ports.join(", ")} of this computer. Close one, and try again.`,
    );
  }

  /** Where GitHub sends the browser. */
  get address(): string {
    return `${this.#origin}${RETURN_PATH}`;
  }

  /**
   * Serves a page once, and gives its address. Whoever reads that address in the list of
   * processes after the browser opened it gets nothing.
   */
  serve(page: string): string {
    this.#start = { once: randomText(), page };
    return `${this.#origin}${START_PATH}?once=${this.#start.once}`;
  }

  /** Stops listening. What was answered already still reaches the browser. */
  close(): void {
    this.#server.close();
    this.#server.closeIdleConnections();
    setTimeout(() => this.#server.closeAllConnections(), 1000).unref();
  }

  #handle(request: IncomingMessage, response: ServerResponse): void {
    const refuse = () => response.writeHead(404, HEADERS).end();
    const url = this.#isOpen() ? this.#read(request) : undefined;
    if (!url) return void refuse();
    const { pathname, searchParams } = url;
    if (pathname === START_PATH && this.#start && has(searchParams, "once", this.#start.once)) {
      const { page } = this.#start;
      this.#start = undefined;
      response.writeHead(200, HEADERS).end(page);
      return;
    }
    if (pathname !== RETURN_PATH || this.#used || !has(searchParams, "state", this.#state)) {
      return void refuse();
    }
    // Before anything that waits, so that a second return finds it used.
    this.#used = true;
    const [code, ...others] = searchParams.getAll("code");
    this.#resolve({
      code: code !== undefined && others.length === 0 && CODE.test(code) ? code : undefined,
      reply: (reply) => {
        if ("to" in reply) response.writeHead(303, { ...HEADERS, Location: reply.to }).end();
        else response.writeHead(200, HEADERS).end(reply.page);
      },
    });
  }

  /** The address of a request that a browser on this computer sent here; undefined for others. */
  #read({ method, rawHeaders, url = "" }: IncomingMessage): URL | undefined {
    // Names and values, in turns.
    const hosts = rawHeaders.filter((_, at) => /^host$/i.test(rawHeaders[at - 1] ?? "") && at % 2);
    // A page elsewhere can point a name of its own at this computer, and then `Host` has it.
    if (method !== "GET" || hosts.length !== 1 || `http://${hosts[0]}` !== this.#origin) {
      return undefined;
    }
    return url.startsWith("/") ? (URL.parse(`${this.#origin}${url}`) ?? undefined) : undefined;
  }
}

function listens(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      server.removeAllListeners("error");
      server.on("error", () => {});
      resolve(true);
    });
  });
}

/** Whether a parameter comes exactly once with a value, compared in constant time. */
function has(params: URLSearchParams, name: string, expected: string): boolean {
  const [given, ...others] = params.getAll(name);
  if (given === undefined || others.length > 0) return false;
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function htmlPage(title: string, body: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(title)}</title><h1>${escapeHtml(title)}</h1>${body}</html>`;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
