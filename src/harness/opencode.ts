import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "../budget.ts";
import { E2E } from "../e2e.ts";
import { program, TEMP_DIRS } from "../sandbox.ts";
import type { Harness, HarnessCommand, HarnessOptions, McpServer } from "./harness.ts";

/** An OpenCode platform package: its npm name and `dist.integrity`. */
export interface OpenCodePackage {
  name: string;
  integrity: string;
}

/** Pinned version and npm `dist.integrity` of each platform package. See docs/development/dependencies.md. */
export const OPENCODE_VERSION = "1.18.32";
export const OPENCODE_PACKAGES: Record<string, OpenCodePackage> = {
  "linux-x64": {
    name: "opencode-linux-x64",
    integrity:
      "sha512-CIatvoyi8V5a56xyw6ZUnsKxB9wqYIZqfNeqUNWhBBY4aENAm907LP0xXAwL6tR0cYbqNl2+Dvx8mOqXIxbDeQ==",
  },
  "linux-arm64": {
    name: "opencode-linux-arm64",
    integrity:
      "sha512-SDMw716oYxxJ9CWDO5roCpziw98ANwPZSz6L8evUOHkFCq6OU31xZGQwv/T1ROJnoPNJKWODmm1vzS6s6uEgUA==",
  },
};

/** The provider ID OpenCode knows Codeman's self-hosted inference by. */
export const SELF_HOSTED_PROVIDER = "codeman";

/**
 * Configuration passed through `OPENCODE_CONFIG_CONTENT`, which overrides the repository's own
 * `opencode.json`. Every permission is explicit: nobody is there to answer an `ask`. With
 * `provider`, the only provider is an OpenAI-compatible one at Codeman's gateway, whose token
 * this configuration holds; otherwise OpenRouter, whose key is in the environment.
 */
export function openCodeConfig(
  model: string,
  instructions?: string,
  provider?: HarnessOptions["provider"] & { apiKey: string },
  mcp: readonly McpServer[] = [],
  directories: readonly string[] = [],
): Record<string, unknown> {
  const id = provider ? SELF_HOSTED_PROVIDER : "openrouter";
  const limit = provider?.contextLength
    ? {
        limit: {
          context: provider.contextLength,
          output: Math.min(32_768, Math.floor(provider.contextLength / 4)),
        },
      }
    : {};
  // OpenCode's catalog does not list the gateway's models, so without these they read text only:
  // OpenCode replaces their images with an error (docs/web/opencode/, transform.ts).
  const vision = provider?.vision
    ? { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } }
    : {};
  return {
    $schema: "https://opencode.ai/config.json",
    // Added to the repository's AGENTS.md, not used in its place.
    ...(instructions ? { instructions: [instructions] } : {}),
    autoupdate: false,
    share: "disabled",
    enabled_providers: [id],
    model: `${id}/${model}`,
    // Registers the model in case the model catalog does not list it yet.
    provider: provider
      ? {
          [id]: {
            npm: "@ai-sdk/openai-compatible",
            name: "Codeman",
            options: { baseURL: provider.baseUrl, apiKey: provider.apiKey },
            models: { [model]: { name: model, ...limit, ...vision } },
          },
        }
      : {
          openrouter: {
            ...(E2E?.endpoints.openRouter
              ? { options: { baseURL: `${E2E.endpoints.openRouter}/api/v1` } }
              : {}),
            models: { [model]: {} },
          },
        },
    // Codeman's MCP servers: local servers OpenCode starts over stdio, whose tools are named
    // `<server>_<tool>` (docs/web/opencode/, mcp/catalog.ts and session/tools.ts).
    ...(mcp.length > 0
      ? {
          mcp: Object.fromEntries(
            mcp.map((server) => [
              server.name,
              { type: "local", command: server.command, enabled: true, timeout: server.timeoutMs },
            ]),
          ),
        }
      : {}),
    permission: {
      read: "allow",
      edit: "allow",
      glob: "allow",
      grep: "allow",
      bash: "allow",
      task: "allow",
      skill: "allow",
      lsp: "allow",
      webfetch: "deny",
      websearch: "deny",
      // Outside the working tree, only the jail's temporary directories. A tool asks for
      // `<directory>/*`, and the last matching rule wins (docs/web/opencode/, shell.ts,
      // external-directory.ts and permission/index.ts).
      external_directory: {
        "*": "deny",
        ...Object.fromEntries([...TEMP_DIRS, ...directories].map((dir) => [`${dir}/*`, "allow"])),
      },
      question: "deny",
      doom_loop: "deny",
      // MCP tools ask by default: nobody is there to answer.
      ...Object.fromEntries(mcp.map((server) => [`${server.name}_*`, "allow"])),
    },
  };
}

/** `pkg`'s tarball from the npm registry, checked against its pinned integrity. */
export async function downloadOpenCode(pkg: OpenCodePackage, fetchFn: Fetch): Promise<Buffer> {
  const url = `https://registry.npmjs.org/${pkg.name}/-/${pkg.name}-${OPENCODE_VERSION}.tgz`;
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`Downloading ${url} failed with ${response.status}.`);
  const tarball = Buffer.from(await response.arrayBuffer());
  const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
  if (integrity !== pkg.integrity) {
    throw new Error(`${pkg.name}@${OPENCODE_VERSION} does not match its pinned integrity.`);
  }
  return tarball;
}

export const openCode: Harness = {
  name: "opencode",
  // A stopped session keeps what it stored (docs/web/opencode/, session.ts and run.ts).
  resumes: true,

  async install(dir: string): Promise<string> {
    const platform = `${process.platform}-${process.arch}`;
    const pkg = OPENCODE_PACKAGES[platform];
    if (!pkg) throw new Error(`The OpenCode harness does not support ${platform} runners.`);
    const tarball = await downloadOpenCode(pkg, E2E?.fetch ?? fetch);

    mkdirSync(dir, { recursive: true });
    const file = join(dir, "opencode.tgz");
    writeFileSync(file, tarball);
    const tar = spawnSync(program("tar"), ["-xzf", file, "-C", dir, "package/bin/opencode"], {
      stdio: "inherit",
    });
    if (tar.status !== 0) throw new Error("Extracting OpenCode failed.");
    const executable = join(dir, "package", "bin", "opencode");
    chmodSync(executable, 0o755);
    return executable;
  },

  command({
    executable,
    model,
    apiKey,
    provider,
    prompt,
    instructions,
    resume,
    mcp,
    directories,
  }: HarnessOptions): HarnessCommand {
    const config = openCodeConfig(
      model,
      instructions,
      provider && { ...provider, apiKey },
      mcp,
      directories,
    );
    return {
      file: executable,
      // `--continue` takes the last session that is not a subagent's.
      args: [
        "run",
        "--format",
        "json",
        "--model",
        `${provider ? SELF_HOSTED_PROVIDER : "openrouter"}/${model}`,
        ...(resume ? ["--continue"] : []),
        prompt,
      ],
      // Secrets only in the environment: any user can list arguments.
      env: {
        ...(provider ? {} : { OPENROUTER_API_KEY: apiKey }),
        OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
        // The e2e suite runs offline: OpenCode keeps the catalog its release embeds, and skips
        // the background refresh from models.opencode.ai (docs/web/opencode/, models-dev.ts).
        ...(E2E ? { OPENCODE_DISABLE_MODELS_FETCH: "1" } : {}),
      },
    };
  },
};
