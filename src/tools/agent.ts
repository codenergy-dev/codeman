import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "../budget.ts";
import { copyLiveAgentFile } from "../collect.ts";
import { E2E } from "../e2e.ts";
import type { McpServer } from "../harness/harness.ts";
import type { AgentAccess } from "../inference/access.ts";
import { isPodProvider } from "../inference/providers.ts";
import type { GeneratorKind } from "../kinds.ts";
import { BRIDGE, MCP_BRIDGE } from "../mcp.ts";
import type { Log } from "../runtime/runtime.ts";
import {
  type AgentUser,
  installForAgent,
  type JailMounts,
  sudo,
  writeAsAgentInJail,
} from "../sandbox.ts";
import type { ToolSettings } from "../settings.ts";
import { ASSETS_STAGE, isMediaStage, MEDIA_STAGES } from "../stages.ts";
import { oneLine } from "../text.ts";
import {
  type AgentFiles,
  GENERATORS_SERVER_NAME,
  type GeneratorBackend,
  Generators,
  TOOL_KINDS,
  type ToolName,
} from "./generators.ts";
import { openRouterBackend } from "./openrouter.ts";
import { gatewayOf, podBackend } from "./pod.ts";

/**
 * The generators' tools of one agent job, as its harness and jail get them: Codeman's MCP server
 * outside the jail, its socket bound into the jail, and the backends that hold the run's
 * credential, which the server never gives the agent (decision 8 of the plan for generators).
 */

/** Where the tools' sockets are on the runner, and what each jail sees. */
export const TOOL_PATHS = {
  /** Each agent's socket, which only its user may use; hidden in every jail. */
  sockets: "/run/codeman-tools/sockets",
  /** What each jail sees: its own socket. */
  jail: "/run/codeman-tools/jail",
} as const;

/** The agent's socket of the generators' tools, in its jail. */
export const MEDIA_SOCKET = `${TOOL_PATHS.jail}/media.sock`;

/** How long the harness waits for a tool, beyond the longest a tool waits for its job. */
const CALL_MARGIN_MS = 60_000;

/** A tool pod's run that `open-key` opened for the agent: its gateway, and its run's token. */
export interface ToolPodAccess {
  /** The tool profiles it serves. */
  profiles: readonly string[];
  baseUrl: string;
  token: string;
}

/** What a tool's backend needs of the run: the agent's access to its model, which it shares. */
export interface ToolInputs {
  tools: readonly ToolSettings[];
  access: Pick<AgentAccess, "apiKey" | "baseUrl">;
  /** The runs on the tools' pods outside the agent's instance (decision 4 of the plan). */
  pods?: readonly ToolPodAccess[] | undefined;
  fetch?: Fetch;
  log: Log;
}

/**
 * The backends of the agent's tools: on its own instance, its group's pod through the pod's
 * gateway and the run's token, or on OpenRouter its group's task key, each from its model's
 * catalog entry; outside it, the pod that `open-key` opened a run on for the tool, with that run's
 * token. A tool whose pod did not open is left out, with a warning.
 */
export async function generatorBackends(inputs: ToolInputs): Promise<GeneratorBackend[]> {
  const fetchFn = inputs.fetch ?? E2E?.fetch ?? fetch;
  const backends: GeneratorBackend[] = [];
  for (const tool of inputs.tools) {
    const { kind, profile, settings, shared } = tool;
    if (!shared) {
      const pod = inputs.pods?.find(({ profiles }) => profiles.includes(profile));
      if (!pod) {
        inputs.log.warning(
          `The ${kind} tool's profile \`${profile}\` runs on a pod of its own, which open-key did not open for this run: the agent goes without it. See open-key's log.`,
        );
        continue;
      }
      backends.push(
        podBackend(
          { gateway: gatewayOf(pod.baseUrl), token: pod.token, fetch: fetchFn },
          kind,
          settings.model,
        ),
      );
      continue;
    }
    if (isPodProvider(settings.provider) && inputs.access.baseUrl) {
      backends.push(
        podBackend(
          {
            gateway: gatewayOf(inputs.access.baseUrl),
            token: inputs.access.apiKey,
            fetch: fetchFn,
          },
          kind,
          settings.model,
        ),
      );
      continue;
    }
    if (settings.provider === "openrouter" && !inputs.access.baseUrl) {
      const backend = await openRouterBackend(
        { key: inputs.access.apiKey, fetch: fetchFn },
        kind,
        settings.model,
        inputs.log,
      );
      if (backend) backends.push(backend);
      continue;
    }
    inputs.log.warning(
      `The ${kind} tool's profile \`${profile}\` is on \`${settings.provider}\`, which serves no generator here: the agent goes without it.`,
    );
  }
  return backends;
}

/** The harness's definition of the tools' server: the bridge to the jail's socket, no secret. */
export function mediaServer(longestWaitMs: number): McpServer {
  return {
    name: GENERATORS_SERVER_NAME,
    command: [BRIDGE.node, BRIDGE.script, MEDIA_SOCKET],
    timeoutMs: longestWaitMs + CALL_MARGIN_MS,
  };
}

/** The jail's mounts for the tools: the agent's own socket, and the others hidden. */
export function mediaMounts(user: AgentUser): JailMounts {
  return {
    binds: [{ source: `${TOOL_PATHS.sockets}/${user.name}.sock`, target: MEDIA_SOCKET }],
    hide: [TOOL_PATHS.sockets],
  };
}

/** The agent's work tree, read as the agent while it runs, and written as the agent in a jail. */
export function agentFiles(worktree: string, user: AgentUser, scratch: string): AgentFiles {
  return {
    read(path, maxBytes) {
      const copy = join(scratch, `source-${randomBytes(8).toString("hex")}`);
      try {
        return copyLiveAgentFile(`${worktree}/${path}`, copy, maxBytes, user)
          ? readFileSync(copy)
          : undefined;
      } catch {
        return undefined;
      } finally {
        rmSync(copy, { force: true });
      }
    },
    write(path, bytes) {
      writeAsAgentInJail(`${worktree}/${path}`, bytes, user);
    },
  };
}

/** A running tools' server, and what the harness and the jail need to reach it. */
export interface AgentTools {
  server: McpServer;
  mounts: JailMounts;
  /** The kinds of the tools the server offers. */
  kinds: GeneratorKind[];
  close(): Promise<void>;
}

/**
 * The generator tools a stage's agent goes without, and why (decision 2 of the plan for media
 * stages in teams): its agent runs all the same, with a warning in its job's log and in its run
 * comment, and its prompt says so. Written in the agent job's manifest, for the run comment.
 */
export interface MissingTools {
  /** The kinds it goes without. */
  kinds: GeneratorKind[];
  /**
   * Why: no generator profile of these kinds serves the stage (`unserved`), their profiles run on
   * pods of their own that `open-key` did not open for the run (`pod`), or the tools' server could
   * not start them (`start`).
   */
  reason: "unserved" | "pod" | "start";
  /** The profiles whose pods did not open, for `pod`. */
  profiles?: string[] | undefined;
}

/**
 * The generator tools a stage's agent goes without, once its tools' server started with `started`
 * kinds: a media stage's, when none of the kinds its stage makes files with started
 * (`MEDIA_STAGES`); the assets stage's, each kind of its profiles that did not start. Undefined
 * otherwise, and for every other stage, whose tools are optional, as the preview's and design's
 * are. `pods` are the pods `open-key` opened for the run's tools outside the agent's instance.
 */
export function missingTools(
  stage: string | undefined,
  tools: readonly ToolSettings[],
  started: readonly GeneratorKind[],
  pods: readonly Pick<ToolPodAccess, "profiles">[] = [],
): MissingTools | undefined {
  const reached = (tool: ToolSettings) =>
    tool.shared || pods.some(({ profiles: served }) => served.includes(tool.profile));
  const missing = (kinds: readonly GeneratorKind[]): MissingTools => {
    const profiles = tools.filter((tool) => kinds.includes(tool.kind));
    if (profiles.length === 0) return { kinds: [...kinds], reason: "unserved" };
    if (profiles.some(reached)) return { kinds: [...kinds], reason: "start" };
    return { kinds: [...kinds], reason: "pod", profiles: profiles.map((tool) => tool.profile) };
  };
  if (isMediaStage(stage)) {
    const needed: readonly GeneratorKind[] = MEDIA_STAGES[stage];
    return needed.some((kind) => started.includes(kind)) ? undefined : missing(needed);
  }
  if (stage !== ASSETS_STAGE) return undefined;
  const lacking = [...new Set(tools.map((tool) => tool.kind))].filter(
    (kind) => !started.includes(kind),
  );
  return lacking.length > 0 ? missing(lacking) : undefined;
}

/** Kinds as code, joined with `and`. */
function kindsText(kinds: readonly GeneratorKind[]): string {
  const named = kinds.map((kind) => `\`${kind}\``);
  return named.length > 1
    ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`
    : (named[0] ?? "");
}

/** Why a stage goes without its tools, in English, for its job's log and its agent's prompt. */
export function missingToolsWhy(stage: string, missing: MissingTools): string {
  const profiles = missing.profiles ?? [];
  switch (missing.reason) {
    case "unserved":
      return `no generator profile of kind ${kindsText(missing.kinds)} serves the ${stage} stage`;
    case "pod":
      return `${profiles.length > 1 ? "the pods of its profiles" : "the pod of its profile"} ${profiles.map((profile) => `\`${profile}\``).join(", ")} could not open for this run`;
    case "start":
      return "the generators' tools could not start them";
  }
}

/** The warning in the job's log of a stage that goes without its tools: its agent runs. */
export function missingToolsWarning(stage: string, missing: MissingTools): string {
  return `The ${stage} stage goes without its generator tools of kind ${kindsText(missing.kinds)}: ${missingToolsWhy(stage, missing)}. Its agent runs all the same: it makes its files by other means, or reports what it could not make.`;
}

/**
 * The task file's section on the generator tools: a media stage's, when it goes without them; the
 * assets stage's, always, with the kinds it has. Undefined for the other stages.
 */
export function toolsSection(
  stage: string | undefined,
  started: readonly GeneratorKind[],
  missing: MissingTools | undefined,
): string | undefined {
  const without =
    "Follow your instructions for working without your tools: make each file by other means when they can reach the quality it needs, and otherwise report `partial` or `blocked`, saying which files suffered and naming the tools that would help.";
  if (isMediaStage(stage)) {
    if (!missing) return undefined;
    return `## Your generator tools\n\nYour stage makes its files with generator tools of kind ${kindsText(missing.kinds)}, and none is available in this run: ${missingToolsWhy(stage, missing)}. ${without}`;
  }
  if (stage !== ASSETS_STAGE) return undefined;
  const kinds = [...new Set(started)];
  const has =
    kinds.length > 0
      ? `You have generator tools of kind ${kindsText(kinds)} in this run.`
      : "You have no generator tool in this run.";
  const lacks = missing
    ? ` Those of kind ${kindsText(missing.kinds)} are not available: ${missingToolsWhy(stage, missing)}.`
    : kinds.length > 0
      ? ""
      : " No generator profile serves this stage.";
  const rest =
    kinds.length > 0 ? "Make every other file by other means." : "Make every file by other means.";
  return `## Your generator tools\n\n${has}${lacks} ${rest} ${without}`;
}

/**
 * What a stage's agent is told of its generator tools once their server started with `started`
 * kinds: the tools it goes without, for its manifest, with a warning in the log; and the task
 * file's section on its tools, if any.
 */
export function toolsNotice(inputs: {
  stage: string | undefined;
  tools: readonly ToolSettings[];
  started: readonly GeneratorKind[];
  pods?: readonly Pick<ToolPodAccess, "profiles">[] | undefined;
  log: Pick<Log, "warning">;
}): { missing?: MissingTools | undefined; section?: string | undefined } {
  const missing = missingTools(inputs.stage, inputs.tools, inputs.started, inputs.pods);
  if (missing && inputs.stage) inputs.log.warning(missingToolsWarning(inputs.stage, missing));
  return { missing, section: toolsSection(inputs.stage, inputs.started, missing) };
}

/** A task file with a section added at its end. */
export function withSection(prompt: string, section: string): string {
  return `${prompt.replace(/\n+$/, "")}\n\n${section}\n`;
}

/**
 * Starts the agent's tools when a generator serves its stage: installs the bridge, listens on the
 * agent's socket, which only its user may open, and returns how the harness reaches it. Undefined
 * when no tool serves the stage.
 */
export async function startGeneratorTools(inputs: {
  backends: readonly GeneratorBackend[];
  worktree: string;
  user: AgentUser;
  /** A directory of the job's own, outside every jail. */
  scratch: string;
  refused(path: string, bytes: number): string | undefined;
  maxFileBytes: number;
  log: Log;
}): Promise<AgentTools | undefined> {
  if (inputs.backends.length === 0) return undefined;
  const generators = new Generators({
    backends: inputs.backends,
    files: agentFiles(inputs.worktree, inputs.user, inputs.scratch),
    refused: inputs.refused,
    maxFileBytes: inputs.maxFileBytes,
    log: inputs.log,
  });
  try {
    installForAgent(process.execPath, "node");
    const bridge = join(inputs.scratch, "mcp-bridge.mjs");
    writeFileSync(bridge, MCP_BRIDGE);
    installForAgent(bridge, "mcp-bridge.mjs");
    const runner = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    sudo("mkdir", ["-p", TOOL_PATHS.sockets, TOOL_PATHS.jail]);
    sudo("touch", [MEDIA_SOCKET]);
    sudo("chown", [runner, TOOL_PATHS.sockets]);
    sudo("chmod", ["711", TOOL_PATHS.sockets]);
    const socket = `${TOOL_PATHS.sockets}/${inputs.user.name}.sock`;
    rmSync(socket, { force: true });
    await generators.listen(socket);
    sudo("chown", [`${inputs.user.name}:${inputs.user.name}`, socket]);
    sudo("chmod", ["600", socket]);
  } catch (error) {
    // The run goes on without its tools: they serve the stage, they are not its work.
    await generators.close();
    inputs.log.warning(
      `The generators' tools could not start, so the agent goes without them: ${oneLine(error instanceof Error ? error.message : String(error))}`,
    );
    return undefined;
  }
  inputs.log.info(
    `The agent's tools: ${generators
      .tools()
      .map((tool) => `${GENERATORS_SERVER_NAME}_${tool.name}`)
      .join(", ")}.`,
  );
  let closed: Promise<void> | undefined;
  return {
    server: mediaServer(generators.longestWaitMs),
    mounts: mediaMounts(inputs.user),
    kinds: [
      ...new Set(
        generators.tools().map((tool) => TOOL_KINDS[tool.name as ToolName] as GeneratorKind),
      ),
    ],
    close: () => {
      closed ??= generators.close();
      return closed;
    },
  };
}
