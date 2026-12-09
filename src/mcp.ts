import { createServer, type Server, type Socket } from "node:net";
import type { Log } from "./runtime/runtime.ts";
import { oneLine } from "./text.ts";

/**
 * Codeman's local MCP servers, written in-house: the team's chat (`chat.ts`) and the generators'
 * tools (`tools/generators.ts`). Each agent reaches a server through its own Unix socket, bound
 * into its jail, so the server knows who calls from the socket, never from what a message says.
 *
 * Each socket speaks the stdio transport's framing: JSON-RPC messages, one per line
 * (docs/web/modelcontextprotocol/transports.md), with the lifecycle's `initialize`
 * (docs/web/modelcontextprotocol/lifecycle.md) and the tools' `tools/list` and `tools/call`
 * (docs/web/modelcontextprotocol/tools.md). Each agent's harness starts `MCP_BRIDGE`, which copies
 * its standard input and output to the socket.
 */

/** The protocol version the servers prefer; they answer a client's own when they know it. */
export const PROTOCOL_VERSION = "2025-11-25";
const KNOWN_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** The longest line a server reads; a longer one ends the connection. */
const MAX_LINE_BYTES = 64 * 1024;

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What one caller's session of a server answers. */
export interface McpHandler {
  serverInfo: { name: string; version: string };
  instructions: string;
  tools(): ToolDef[];
  call(name: string, input: Record<string, unknown>): Promise<ToolResult>;
}

export function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

export function failed(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** The answer to one JSON-RPC line, or undefined when none is due, as for a notification. */
export async function mcpAnswer(handler: McpHandler, line: string): Promise<string | undefined> {
  if (line.trim() === "") return undefined;
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return error(null, -32700, "Parse error.");
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return error(null, -32600, "Invalid request: one JSON-RPC message per line.");
  }
  const { id, method, params } = message as { id?: unknown; method?: unknown; params?: unknown };
  const valid = typeof id === "string" || typeof id === "number";
  if (typeof method !== "string") {
    // A response to a request of ours: the servers send none.
    return valid || id === undefined ? undefined : error(null, -32600, "Invalid request.");
  }
  if (!valid) return undefined; // A notification, such as notifications/initialized.
  const args =
    typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
  switch (method) {
    case "initialize": {
      const asked = typeof args.protocolVersion === "string" ? args.protocolVersion : "";
      return result(id, {
        protocolVersion: KNOWN_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: handler.serverInfo,
        instructions: handler.instructions,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: handler.tools() });
    case "tools/call": {
      const name = typeof args.name === "string" ? args.name : "";
      if (!handler.tools().some((tool) => tool.name === name)) {
        return error(id, -32602, `Unknown tool: ${oneLine(name).slice(0, 100)}`);
      }
      const input =
        typeof args.arguments === "object" && args.arguments !== null
          ? (args.arguments as Record<string, unknown>)
          : {};
      return result(id, await handler.call(name, input));
    }
    default:
      return error(id, -32601, `Method not found: ${oneLine(method).slice(0, 100)}`);
  }
}

function result(id: string | number, value: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result: value });
}

function error(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

/**
 * The Unix sockets of one server, each with its caller's handler: lines are answered in order,
 * one connection at a time or several.
 */
export class McpSockets {
  readonly #log: Log;
  /** What the log calls the server, such as "the chat". */
  readonly #label: string;
  readonly #servers: Server[] = [];
  readonly #sockets = new Set<Socket>();

  constructor(label: string, log: Log) {
    this.#label = label;
    this.#log = log;
  }

  /** Listens on `path`, answering each line with `handle`; `caller` names who calls, for the log. */
  async listen(
    path: string,
    caller: string,
    handle: (line: string) => Promise<string | undefined>,
  ): Promise<void> {
    const server = createServer((socket) => this.#serve(caller, socket, handle));
    this.#servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  }

  /** Ends every connection, and stops listening. */
  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await Promise.all(
      this.#servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }

  #serve(
    caller: string,
    socket: Socket,
    handle: (line: string) => Promise<string | undefined>,
  ): void {
    this.#sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    let queue = Promise.resolve();
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_LINE_BYTES && !buffer.includes("\n")) {
        this.#log.warning(
          `${caller} sent a line over ${MAX_LINE_BYTES} bytes to ${this.#label}; its connection ends.`,
        );
        socket.destroy();
        return;
      }
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        queue = queue.then(async () => {
          const answer = await handle(line).catch((failure: unknown) => {
            this.#log.warning(
              `${this.#label} failed to answer ${caller}: ${oneLine(String(failure))}`,
            );
            return undefined;
          });
          if (answer !== undefined && !socket.destroyed) socket.write(`${answer}\n`);
        });
        at = buffer.indexOf("\n");
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.#sockets.delete(socket));
  }
}

/**
 * The bridge each agent's OpenCode starts as a local MCP server (docs/web/opencode/, mcp/index.ts):
 * it copies its standard input to the socket its argument names, and the socket to its standard
 * output, until either ends. It runs as the agent, in its jail, with Node.js.
 */
export const MCP_BRIDGE = `import { connect } from "node:net";
const socket = connect(process.argv[2]);
socket.on("error", (error) => {
  process.stderr.write("codeman mcp: " + error.message + "\\n");
  process.exit(1);
});
socket.on("close", () => process.exit(0));
process.stdin.on("end", () => socket.end());
process.stdin.pipe(socket);
socket.pipe(process.stdout);
`;

/** Where Codeman's Node.js and the bridge are, for the agent: copied where only root writes. */
export const BRIDGE = { node: "/opt/codeman/node", script: "/opt/codeman/mcp-bridge.mjs" };
