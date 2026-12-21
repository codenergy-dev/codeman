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

test("the tools the agent's pod serves get backends; one on a pod of its own needs its run", async () => {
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
  assert.match(
    warnings[0] ?? "",
    /`speech-profile` runs on a pod of its own, which open-key did not open for this run/,
  );
});

test("a tool on a pod of its own reaches it with that pod's run, not the agent's", async () => {
  const seen: { url: string; token: string | null }[] = [];
  const backends = await generatorBackends({
    tools: [tool("speech", "salad-pod", false), tool("3d", "runpod-pod", false)],
    // An agent on OpenRouter: its key reaches no pod.
    access: { apiKey: "sk-or-task-key" },
    pods: [
      { profiles: ["speech-profile"], baseUrl: "https://voice.example/v1", token: "voice-token" },
    ],
    fetch: async (input, init) => {
      seen.push({
        url: String(input),
        token: new Headers(init?.headers).get("authorization"),
      });
      return Response.json({ id: "a".repeat(32), state: "queued" }, { status: 202 });
    },
    log: quiet,
  });
  assert.deepEqual(
    backends.map(({ kind, model, where }) => [kind, model, where]),
    [["speech", "org/speech", "the pod"]],
    "the 3d tool, whose pod did not open, goes without",
  );
  const [speech] = backends;
  const call = speech?.tools[0];
  assert.ok(speech && call);
  const stop = new AbortController();
  // Answers no job's state: the call fails once submitted, which is all this test needs.
  await speech
    .generate({
      tool: call.name,
      params: { text: "Hello." },
      images: {},
      format: "mp3",
      waitMs: 1,
      signal: stop.signal,
    })
    .catch(() => undefined);
  stop.abort();
  assert.ok(seen.length > 0);
  for (const { url, token } of seen) {
    assert.ok(url.startsWith("https://voice.example/generators"), url);
    assert.equal(token, "Bearer voice-token");
  }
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
  // The catalog, then the model's endpoints' record, both public.
  assert.deepEqual(seen, [
    "https://openrouter.ai/api/v1/images/models",
    "https://openrouter.ai/api/v1/images/models/org/image/endpoints",
  ]);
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
  const video = tool("video", "runpod-pod", false);
  assert.match(
    mediaToolsProblem("video", [video]) ?? "",
    /its profile `video-profile` runs on a pod of its own, which open-key did not open for this run: see its log\. The agent did not run\./,
  );
  // Its pod's run, which open-key opened, serves it.
  assert.equal(
    mediaToolsProblem("video", [video], undefined, [{ profiles: ["video-profile"] }]),
    undefined,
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
