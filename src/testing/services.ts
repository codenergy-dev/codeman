import { once } from "node:events";
import { rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { dirname } from "node:path";
import type { TestContext } from "node:test";
import { DOCTOR_OPERATIONS } from "../operator/doctor/operations.ts";
import type { Operation } from "../operator/operations.ts";
import type { Network } from "../operator/service-http.ts";
import { SERVICE_OPERATIONS } from "../operator/service-operations.ts";
import {
  type OpenVault,
  openVault,
  type VaultContents,
  type VaultOptions,
} from "../operator/vault.ts";
import { VAULT_OPERATIONS } from "../operator/vault-operations.ts";
import { type Asked, type Message, shortPlace, TestBroker, type TestCaller } from "./operator.ts";

/**
 * The services, on this computer. A broker reaches them through the `network` of its setup, which
 * only a test can give: `run.ts` starts every broker process, and has none to give. The broker
 * still writes the real `https://` addresses, which are checked before this gets them.
 */

export interface ServiceRequest {
  /** Such as `POST github.com/login/oauth/access_token`. */
  readonly to: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface ServiceReply {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  /** An object is sent as JSON. */
  readonly body?: unknown;
}

/** `hang` never answers, and `cut` closes the connection. */
export type Handler = (
  request: ServiceRequest,
) => ServiceReply | "hang" | "cut" | Promise<ServiceReply | "hang" | "cut">;

export class FakeServices {
  readonly requests: ServiceRequest[] = [];
  readonly #handlers: [string, Handler][] = [];
  readonly #base: string;
  readonly network: Network;
  /** Changes every answer before it is sent, such as by planting credentials in it. */
  change: (reply: ServiceReply) => ServiceReply = (reply) => reply;
  /** The calls without an answer yet. */
  inFlight = 0;

  private constructor(base: string, ports: readonly number[]) {
    this.#base = base;
    this.network = {
      ports,
      fetch: async (url, init) => {
        if (typeof url !== "string" || !url.startsWith("https://")) {
          throw new Error("The broker calls a service without HTTPS.");
        }
        // The real `fetch`, so that redirects, limits and cancellations are the real ones.
        this.inFlight += 1;
        try {
          return await fetch(`${this.#base}/${url.slice("https://".length)}`, init);
        } finally {
          this.inFlight -= 1;
        }
      },
    };
  }

  static async start(t: TestContext, ports: readonly number[] = [0]): Promise<FakeServices> {
    let services: FakeServices | undefined;
    const server = createServer(async (incoming, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const url = (incoming.url as string).slice(1);
      const call = {
        to: `${incoming.method} ${url.replace(/\?.*/, "")}`,
        url: `https://${url}`,
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      const reply = await (services as FakeServices).#answer(call);
      if (reply === "hang") return;
      if (reply === "cut") return void incoming.socket.destroy();
      const { status = 200, headers = {}, body = "" } = (services as FakeServices).change(reply);
      response.writeHead(status, headers);
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    services = new FakeServices(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ports,
    );
    return services;
  }

  /** Answers the calls whose `to` starts with this text. The latest handler counts. */
  on(to: string, handler: Handler | ServiceReply): void {
    this.#handlers.unshift([to, typeof handler === "function" ? handler : () => handler]);
  }

  /** The calls whose `to` starts with this text. */
  sent(to = ""): ServiceRequest[] {
    return this.requests.filter((one) => one.to.startsWith(to));
  }

  async #answer(call: ServiceRequest) {
    this.requests.push(call);
    const found = this.#handlers.find(([to]) => call.to.startsWith(to));
    return found ? found[1](call) : { status: 404, body: { message: "Not Found" } };
  }
}

/** A broker with the operations on services, an open vault and services on this computer. */
export class ServiceBroker extends TestBroker {
  readonly services: FakeServices;
  me!: TestCaller;

  private constructor(
    t: TestContext,
    services: FakeServices,
    contents: VaultContents,
    operations: readonly Operation[],
    more: { options?: VaultOptions },
  ) {
    super(shortPlace(t), {
      operations: [...VAULT_OPERATIONS, ...SERVICE_OPERATIONS, ...DOCTOR_OPERATIONS, ...operations],
      network: services.network,
      contents,
      ...more,
    });
    this.services = services;
  }

  static async start(
    t: TestContext,
    {
      ports = [0],
      contents = { credentials: {}, settings: {} },
      operations = [],
      ...more
    }: StartOptions = {},
  ): Promise<ServiceBroker> {
    const services = await FakeServices.start(t, ports);
    const broker = new ServiceBroker(t, services, contents, operations, more);
    broker.me = await broker.unlocked();
    // Whatever listens or waits ends with the test.
    t.after(async () => {
      broker.broker.lock("signal");
      while (!broker.hasEnded) {
        broker.pass(1000);
        await turn();
      }
      // The log's last line came after the place was removed, and made its directory again.
      rmSync(dirname(broker.place.directory), { recursive: true, force: true });
    });
    return broker;
  }

  /** An operation with its proof. */
  do(op: string, args: Record<string, unknown>): Promise<Message> {
    return this.me.run(op, args, this.password.given());
  }

  check(service: string): Promise<Record<string, unknown>> {
    return this.me.ask("service.check", { service }).then(({ result, error }) => {
      if (!result) throw new Error(`The check failed: ${error?.message}`);
      return result;
    });
  }

  /** What is in the vault's file now, read as another process would. */
  get file(): VaultContents {
    return this.saved().contents;
  }

  saved(): OpenVault {
    return openVault(this.place, "password", this.password.wrapKey());
  }

  /**
   * Lets time pass, by default a second at a time, until something is true. No time passes while
   * a call has no answer, so a slow computer does not make a service slow.
   */
  async wait(isTrue: () => boolean | Promise<boolean>, step = 1000): Promise<void> {
    let idle = 0;
    for (let left = 5000; left > 0; left -= 1) {
      if (await isTrue()) return;
      idle = this.services.inFlight === 0 ? idle + 1 : 0;
      if (step > 0 && idle > 1) this.pass(step);
      await turn();
    }
    throw new Error("It never became true.");
  }

  /** Everything that a caller got, and that is on the disk in clear. */
  get visible(): string {
    return JSON.stringify([this.me.answers, this.lines()]);
  }
}

interface StartOptions {
  ports?: readonly number[];
  contents?: VaultContents;
  /** Operations of the test's own, besides the broker's. */
  operations?: readonly Operation[];
  options?: VaultOptions;
}

/** What a request says of a fact; empty when it has none of that name. */
export function factOf({ read }: Asked, name: string): string {
  return new Map(read.rest).get(`fact.${name}`) ?? "";
}

/** What an answer says to do next, by its codes. */
export function adviceOf({ result, error }: Message): string[] {
  if (!result) throw new Error(`There is no answer: ${error?.message}`);
  return (result.advice as { code: string }[]).map(({ code }) => code);
}

/** Time for what is on its way on this computer's network to arrive. */
export const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 2));

export interface Page {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A request as a browser, or any other program of this computer, sends it. */
export function visit(
  address: string,
  {
    method = "GET",
    host,
    setHost = true,
  }: { method?: string; host?: string | string[]; setHost?: boolean } = {},
): Promise<Page> {
  const { hostname, port, pathname, search } = new URL(address);
  return new Promise((resolve, reject) => {
    const sent = request({
      hostname,
      port,
      path: `${pathname}${search}`,
      method,
      setHost,
      ...(host === undefined ? {} : { headers: { Host: host } }),
      agent: false,
    });
    sent.on("error", reject);
    sent.on("response", async (response) => {
      let body = "";
      response.setEncoding("utf8");
      for await (const chunk of response) body += chunk;
      resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
    });
    sent.end();
  });
}

/** Holds a port of this computer, as another program would, until the test ends. */
export async function holdPort(t: TestContext): Promise<number> {
  const server = createTcpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}
