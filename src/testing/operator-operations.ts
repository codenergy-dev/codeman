import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import * as inspector from "node:inspector";
import { getCACertificates, rootCertificates } from "node:tls";
import { Worker } from "node:worker_threads";
import type { Context, Operation } from "../operator/operations.ts";

/**
 * Operations that only tests have: reads that need a proof, facts, secret arguments, and attempts
 * at what a broker must not do. The broker's own entry, `broker-main.ts`, never has them.
 */

/** A credential that the tests plant in the vault, with characters that each spelling changes. */
export const PLANTED = 'sk-or-v1-planted/"é+?>~\\credential';

/** What the test operations read and do, which a test may change at any time. */
export class World {
  account = "octocat";
  /** Runs while a fact is read. */
  onFact: () => void | Promise<void> = () => {};
  /** Runs inside `test.work`, and gives its answer. */
  work: (context: Context) => unknown = () => ({ text: "done" });
  /** How many times each operation ran. */
  readonly runs: Record<string, number> = {};
  /** The arguments the last run had. */
  last: unknown;
}

const NAME = { type: "text", max: 100, pattern: /[a-z0-9-]+/ } as const;
const TEXT = { type: "text", max: 5000 } as const;

export function testOperations(world: World): Operation[] {
  const ran = (name: string, args?: unknown) => {
    world.runs[name] = (world.runs[name] ?? 0) + 1;
    world.last = args;
  };
  const account = {
    name: "account",
    read: async () => {
      await world.onFact();
      return world.account;
    },
  };
  return [
    {
      name: "test.safe",
      class: "safe-read",
      arguments: {},
      facts: [],
      returns: { text: TEXT },
      run: (context) => {
        ran("test.safe");
        // It needs an open vault, as every read of a service will.
        return { text: String(context.vault.generation), undeclared: "dropped" };
      },
    },
    {
      name: "test.read",
      class: "sensitive-read",
      arguments: { repository: { form: { type: "list", of: NAME, max: 3 } }, run: { form: NAME } },
      facts: [account],
      returns: { text: TEXT },
      run: (_, args) => {
        ran("test.read", [args.get("repository"), args.text("run")]);
        return { text: "a log" };
      },
    },
    {
      name: "test.replace",
      class: "write",
      arguments: {
        service: { form: NAME },
        key: { form: { type: "text", max: 500 }, secret: true },
      },
      facts: [account],
      returns: { generation: { type: "integer", least: 1, most: 1_000_000 } },
      run: ({ vault }, args) => {
        ran("test.replace", args.text("key"));
        const { credentials, settings } = vault.contents;
        vault.replaceContents({
          credentials: { ...credentials, [args.text("service")]: args.text("key") },
          settings,
        });
        return { generation: vault.generation };
      },
    },
    {
      name: "test.spend",
      class: "costs-money",
      arguments: {},
      facts: [{ name: "most", read: () => "2 USD" }],
      returns: {},
      run: () => {
        ran("test.spend");
        return {};
      },
    },
    {
      name: "test.work",
      class: "safe-read",
      arguments: {},
      facts: [],
      returns: {
        text: { ...TEXT, optional: true },
        items: {
          type: "list",
          of: { type: "object", fields: { name: TEXT } },
          max: 10,
          optional: true,
        },
      },
      run: (context) => {
        ran("test.work");
        return world.work(context);
      },
    },
    {
      // Takes any text, to see what a request does with it.
      name: "test.note",
      class: "sensitive-read",
      arguments: { note: { form: { type: "text", max: 200 } } },
      facts: [],
      returns: {},
      run: (_, args) => {
        ran("test.note", args.text("note"));
        return {};
      },
    },
  ];
}

/** Attempts that only make sense in a process of its own. As any safe read, they need an unlock. */
export function processOperations(): Operation[] {
  return [
    {
      name: "test.process",
      class: "safe-read",
      arguments: {},
      facts: [],
      returns: {
        variables: { type: "list", of: TEXT, max: 100 },
        "core-limit": TEXT,
        spawn: TEXT,
        worker: TEXT,
        addon: TEXT,
        "own-inspector": TEXT,
        inspector: { type: "boolean" },
        outside: TEXT,
        "own-roots-only": { type: "boolean" },
      },
      run: async () => ({
        variables: Object.keys(process.env),
        "core-limit": String(coreLimit()),
        spawn: await failure(() => spawn("/bin/echo")),
        worker: await failure(() => new Worker("", { eval: true })),
        addon: await failure(() => process.dlopen({ exports: {} }, "/nothing.node")),
        "own-inspector": await failure(() => inspector.open(0)),
        inspector: inspector.url() !== undefined,
        outside: await failure(async () => (await import("node:fs")).readFileSync("/etc/hosts")),
        "own-roots-only": hasOwnRootsOnly(),
      }),
    },
    {
      name: "test.fetch",
      class: "safe-read",
      arguments: {
        port: { form: { type: "integer", least: 1, most: 65_535 } },
        tls: { form: { type: "boolean" } },
      },
      facts: [],
      returns: { outcome: TEXT },
      run: async (_, args) => {
        const url = `${args.get("tls") ? "https" : "http"}://localhost:${args.integer("port")}/`;
        try {
          return { outcome: await (await fetch(url)).text() };
        } catch (error) {
          return { outcome: String((error as { cause?: { code?: unknown } }).cause?.code) };
        }
      },
    },
    {
      name: "test.crash",
      class: "safe-read",
      arguments: { how: { form: { type: "choice", of: ["error", "rejection"] } } },
      facts: [],
      returns: {},
      run: async (_, args) => {
        const error = Object.assign(new Error(PLANTED), { code: PLANTED });
        if (args.text("how") === "error") {
          setTimeout(() => {
            throw error;
          });
        } else {
          void Promise.reject(error);
        }
        await new Promise(() => {});
      },
    },
  ];
}

/** Whether the roots that TLS trusts are those inside Node.js, compared as certificates. */
function hasOwnRootsOnly(): boolean {
  const print = (root: string) => new X509Certificate(root).fingerprint256;
  const own = new Set(rootCertificates.map(print));
  const trusted = getCACertificates("default");
  return trusted.length === own.size && trusted.every((root) => own.has(print(root)));
}

function coreLimit(): unknown {
  const report = process.report.getReport() as unknown as {
    userLimits: { core_file_size_blocks: { soft: unknown } };
  };
  return report.userLimits.core_file_size_blocks.soft;
}

async function failure(attempt: () => unknown): Promise<string> {
  try {
    await attempt();
    return "it worked";
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}
