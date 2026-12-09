import assert from "node:assert/strict";
import { test } from "node:test";
import { openCode, openCodeConfig } from "../harness/opencode.ts";
import { jailArgs, launcher } from "../sandbox.ts";
import { DEFAULTS, type ToolSettings } from "../settings.ts";
import { TEAM_PATHS } from "../steps/team-agent.ts";
import { quiet, tempFiles } from "../testing/fake-tools.ts";
import {
  generatorBackends,
  MEDIA_SOCKET,
  mediaMounts,
  mediaServer,
  mediaToolsProblem,
  TOOL_PATHS,
} from "./agent.ts";
import { Generators } from "./generators.ts";

const RUN_TOKEN = "run-token-never-in-the-jail";

function tool(kind: ToolSettings["kind"], provider: string, shared: boolean): ToolSettings {
  return {
    kind,
    profile: `${kind}-profile`,
    settings: { ...DEFAULTS, provider, model: `org/${kind}` } as ToolSettings["settings"],
    shared,
  };
}

test("the tools the agent's pod serves get backends; one on a pod of its own waits", async () => {
  const warnings: string[] = [];
  const backends = await generatorBackends({
    tools: [tool("image", "runpod-pod", true), tool("speech", "salad-pod", false)],
    access: { apiKey: RUN_TOKEN, baseUrl: "https://pod-8000.proxy.example/v1" },
    fetch: async () => new Response("{}"),
    log: { info() {}, warning: (line) => warnings.push(line), error() {} },
  });
  assert.deepEqual(
    backends.map(({ kind, model, where }) => [kind, model, where]),
    [["image", "org/image", "the pod"]],
  );
  assert.match(warnings[0] ?? "", /`speech-profile` runs on an instance of its own/);
});

test("a team agent gets the chat and the tools, each through its own socket", () => {
  const user = { name: "codeman-member-1", home: "/home/codeman-member-1" };
  const media = mediaServer(60 * 60_000);
  const chat = {
    name: "team",
    command: ["/opt/codeman/node", "/opt/codeman/mcp-bridge.mjs", `${TEAM_PATHS.jail}/chat.sock`],
    timeoutMs: 180_000,
  };
  const config = openCodeConfig("a/b", undefined, undefined, [chat, media], [TEAM_PATHS.jail]) as {
    mcp: Record<string, { command: string[]; timeout: number }>;
    permission: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(config.mcp), ["team", "media"]);
  assert.deepEqual(config.mcp.media?.command, [
    "/opt/codeman/node",
    "/opt/codeman/mcp-bridge.mjs",
    MEDIA_SOCKET,
  ]);
  assert.equal(config.mcp.media?.timeout, 61 * 60_000, "longer than the longest wait");
  assert.equal(config.permission["team_*"], "allow");
  assert.equal(config.permission["media_*"], "allow");
  assert.deepEqual(mediaMounts(user), {
    binds: [{ source: `${TOOL_PATHS.sockets}/codeman-member-1.sock`, target: MEDIA_SOCKET }],
    hide: [TOOL_PATHS.sockets],
  });
});

test("the run's token for the tools never reaches the jail", async () => {
  // The tools hold the token, outside the jail; the harness gets only the bridge to a socket.
  const generators = new Generators({
    backends: await generatorBackends({
      tools: [tool("image", "runpod-pod", true), tool("video", "runpod-pod", true)],
      access: { apiKey: RUN_TOKEN, baseUrl: "https://pod-8000.proxy.example/v1" },
      log: quiet,
    }),
    files: tempFiles(),
    refused: () => undefined,
    maxFileBytes: 1024,
    log: quiet,
  });
  assert.equal(generators.tools().length, 3);
  // An agent on OpenRouter, say: its own credential is its task key, not the tools' token.
  const command = openCode.command({
    executable: "/opt/codeman/opencode",
    model: "a/b",
    apiKey: "sk-or-task-key",
    prompt: "Read the task.",
    mcp: [mediaServer(generators.longestWaitMs)],
  });
  const user = { name: "codeman-agent", home: "/home/codeman-agent" };
  const mounts = mediaMounts(user);
  const args = jailArgs(command, `${user.home}/work`, launcher({}), (name) => name, user, mounts);
  const jail = JSON.stringify({ args, env: command.env, tools: generators.tools() });
  assert.ok(!jail.includes(RUN_TOKEN));
  assert.ok(jail.includes(MEDIA_SOCKET), "the jail gets a socket, not a credential");
});

test("a tool of the agent's OpenRouter group runs on its task key, from the model's catalog", async () => {
  const seen: string[] = [];
  const backends = await generatorBackends({
    tools: [tool("image", "openrouter", true)],
    access: { apiKey: "sk-or-task-key" },
    fetch: async (input) => {
      seen.push(String(input));
      return Response.json({
        data: [
          {
            id: "org/image",
            supported_parameters: { input_references: { type: "range", min: 0, max: 1 } },
          },
        ],
      });
    },
    log: quiet,
  });
  assert.deepEqual(
    backends.flatMap(({ where, tools }) => tools.map(({ name }) => `${where} ${name}`)),
    ["OpenRouter generate_image", "OpenRouter edit_image"],
  );
  assert.deepEqual(seen, ["https://openrouter.ai/api/v1/images/models"]);
});

test("a media stage without its tool ends before its agent starts; other stages go without", () => {
  const image = tool("image", "runpod-pod", true);
  // Before the server starts, only the profiles are checked.
  assert.match(
    mediaToolsProblem("image", []) ?? "",
    /^The image stage makes its files with a generator's tool, and no generator profile of kind `image` serves it: add one whose `stages` names image, in the agent's group\.$/,
  );
  assert.match(
    mediaToolsProblem("audio", [image]) ?? "",
    /no generator profile of kind `speech` or `music` serves it/,
  );
  assert.match(
    mediaToolsProblem("video", [tool("video", "runpod-pod", false)]) ?? "",
    /its profile `video-profile` runs on an instance of its own, which Codeman does not open in a run yet: put it in the agent's group/,
  );
  assert.equal(mediaToolsProblem("image", [image]), undefined);
  // Once started, the server must offer one of them: it may have failed to start.
  assert.match(
    mediaToolsProblem("image", [image], []) ?? "",
    /no tool of kind `image` could start: see the warnings above\. The agent did not run\./,
  );
  assert.equal(mediaToolsProblem("image", [image], ["image"]), undefined);
  assert.equal(
    mediaToolsProblem("audio", [tool("music", "openrouter", true)], ["music"]),
    undefined,
  );
  // The preview, design and code stages use tools when they have them, and run without.
  for (const stage of ["preview", "design", "code", undefined]) {
    assert.equal(mediaToolsProblem(stage, [], []), undefined, stage);
  }
});
