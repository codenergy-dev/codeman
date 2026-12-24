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
  missingTools,
  missingToolsWarning,
  TOOL_PATHS,
  toolsNotice,
  toolsSection,
  withSection,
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

test("a media stage without its tool runs, told why; other stages go without", () => {
  const image = tool("image", "runpod-pod", true);
  assert.deepEqual(missingTools("image", [], []), { kinds: ["image"], reason: "unserved" });
  assert.deepEqual(missingTools("audio", [image], []), {
    kinds: ["speech", "music"],
    reason: "unserved",
  });
  const video = tool("video", "runpod-pod", false);
  assert.deepEqual(missingTools("video", [video], []), {
    kinds: ["video"],
    reason: "pod",
    profiles: ["video-profile"],
  });
  // Its pod's run opened, or its profile is on the agent's own instance: the server did not start.
  assert.deepEqual(missingTools("video", [video], [], [{ profiles: ["video-profile"] }]), {
    kinds: ["video"],
    reason: "start",
  });
  assert.deepEqual(missingTools("image", [image], []), { kinds: ["image"], reason: "start" });
  assert.equal(missingTools("image", [image], ["image"]), undefined);
  assert.equal(missingTools("audio", [tool("music", "openrouter", true)], ["music"]), undefined);
  // The preview, design and code stages use tools when they have them, and run without.
  for (const stage of ["preview", "design", "code", undefined]) {
    assert.equal(missingTools(stage, [image], []), undefined, stage);
  }
  // The assets stage misses each kind of its profiles that did not start, and none without any.
  assert.equal(missingTools("assets", [], []), undefined);
  assert.deepEqual(missingTools("assets", [image, video], ["image"]), {
    kinds: ["video"],
    reason: "pod",
    profiles: ["video-profile"],
  });

  assert.equal(
    missingToolsWarning("image", { kinds: ["image"], reason: "unserved" }),
    "The image stage goes without its generator tools of kind `image`: no generator profile of kind `image` serves the image stage. Its agent runs all the same: it makes its files by other means, or reports what it could not make.",
  );
  assert.match(
    missingToolsWarning("audio", {
      kinds: ["speech", "music"],
      reason: "pod",
      profiles: ["a", "b"],
    }),
    /of kind `speech` and `music`: the pods of its profiles `a`, `b` could not open for this run\./,
  );
  assert.match(
    missingToolsWarning("image", { kinds: ["image"], reason: "start" }),
    /: the generators' tools could not start them\./,
  );
});

test("the task file says which tools a media stage goes without, and which the assets stage has", () => {
  assert.equal(toolsSection("image", ["image"], undefined), undefined);
  assert.equal(toolsSection("code", [], undefined), undefined);
  const media = toolsSection("image", [], { kinds: ["image"], reason: "unserved" }) ?? "";
  assert.match(
    media,
    /^## Your generator tools\n\nYour stage makes its files with generator tools of kind `image`, and none is available in this run: no generator profile of kind `image` serves the image stage\. Follow your instructions for working without your tools/,
  );
  assert.match(
    media,
    /report `partial` or `blocked`, saying which files suffered and naming the tools that would help\.$/,
  );
  assert.match(
    toolsSection("assets", ["image", "speech"], undefined) ?? "",
    /You have generator tools of kind `image` and `speech` in this run\. Make every other file by other means\./,
  );
  assert.match(
    toolsSection("assets", ["image"], { kinds: ["video"], reason: "start" }) ?? "",
    /kind `image` in this run\. Those of kind `video` are not available: the generators' tools could not start them\./,
  );
  assert.match(
    toolsSection("assets", [], undefined) ?? "",
    /You have no generator tool in this run\. No generator profile serves this stage\. Make every file by other means\./,
  );
  assert.equal(withSection("# Task\n\nDo it.\n\n", "## More"), "# Task\n\nDo it.\n\n## More\n");

  // The notice warns in the log only when tools are missing.
  const warnings: string[] = [];
  const log = { warning: (line: string) => warnings.push(line) };
  const none = toolsNotice({ stage: "image", tools: [], started: [], log });
  assert.deepEqual(none.missing, { kinds: ["image"], reason: "unserved" });
  assert.match(none.section ?? "", /none is available in this run/);
  assert.equal(warnings.length, 1);
  const served = toolsNotice({
    stage: "image",
    tools: [tool("image", "runpod-pod", true)],
    started: ["image"],
    log,
  });
  assert.deepEqual(served, { missing: undefined, section: undefined });
  assert.equal(warnings.length, 1);
});
