import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { adminToken } from "../../src/inference/selfhosted.ts";
import { fakeGeneratorFiles } from "../../src/testing/fake-generators.ts";
import { TEST_COMMIT } from "../../src/testing/fake-releases.ts";
import { QWEN25_05B_CONFIG } from "../../src/testing/gguf.ts";
import { sniff } from "../../src/tools/media.ts";
import {
  CANDIDATES,
  type CheckOptions,
  GPU_MEMORY_GB,
  generationParams,
  OWNER,
  objectPng,
  parseInputs,
  podCheck,
  pullFields,
  runCommit,
  UNFIT_KV_GB,
} from "./check.ts";
import {
  type FakeGpuClass,
  type FakeOptions,
  FakeRunpod,
  type FakeRunpodState,
  type FakeSaladPhase,
  POD_RUNPOD_KEY,
  SALAD_CLASSES,
  SALAD_ORGANIZATION,
  SALAD_PROJECT,
} from "./fake-runpod.ts";
import { NodeWatch } from "./salad.ts";

const KEY = "rpa_TESTKEY0123456789abcdefghijklmnop";

/** The heading of a Runpod pod's system log in its file. */
const SYSTEM_HEADING = "\n--- Runpod's system log: its last lines (source=system) ---\n";
/** The heading of a pod's history in its file, whether it ran or not. */
const HISTORY_HEADING =
  "\nEach read that changed its phase or progress, timed from its creation:\n";
/** The history of a fake Runpod pod that runs from its creation. */
const RAN_HISTORY = `${HISTORY_HEADING}  0 s  running\n`;

/** A new directory for a run's pods' logs. */
function logsDir(): string {
  return mkdtempSync(join(tmpdir(), "codeman-pod-logs-"));
}

/** The pods' logs a run wrote, by file name, each written for the owner alone. */
function readLogs(dir: string | undefined): Map<string, string> {
  const logs = new Map<string, string>();
  if (dir === undefined) return logs;
  for (const name of readdirSync(dir).sort()) {
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600, `${name} is readable by others.`);
    logs.set(name, readFileSync(join(dir, name), "utf8"));
  }
  return logs;
}

/** Checks that no pod's log shows a secret. */
function assertLogsClean(logs: ReadonlyMap<string, string>, hidden: readonly string[]): void {
  for (const [name, text] of logs) {
    for (const secret of hidden) {
      assert.ok(!text.includes(secret), `The log ${name} shows a secret: ${text}`);
    }
  }
}

/**
 * Runs the check against a fake Runpod, with a logs directory unless `logs` is false, and gives
 * what it printed, the fake, and the pods' logs it wrote, which must show no secret.
 */
async function run(
  argv: string[],
  fake: FakeOptions = {},
  more: Partial<CheckOptions> & {
    actions?: boolean;
    env?: Record<string, string>;
    /** Sees each request the check sends, before the fake answers it. */
    observe?: (url: URL, method: string) => void;
    logs?: boolean;
  } = {},
) {
  const lines: string[] = [];
  const runpod = new FakeRunpod(lines, fake);
  const { observe, logs: keep, ...rest } = more;
  const dir = keep === false ? undefined : logsDir();
  const env = {
    ...(rest.env ?? {
      CODEMAN_RUNPOD_API_KEY: KEY,
      GITHUB_SHA: TEST_COMMIT,
      ...(more.actions === false ? {} : { GITHUB_ACTIONS: "true" }),
    }),
    ...(dir ? { CODEMAN_POD_CHECK_LOGS_DIR: dir } : {}),
  };
  const code = await podCheck({
    argv,
    write: (line) => lines.push(line),
    git: () => {
      throw new Error("No git in tests.");
    },
    fetch: observe
      ? (input, init) => {
          observe(
            new URL(input instanceof Request ? input.url : String(input)),
            (init?.method ?? "GET").toUpperCase(),
          );
          return runpod.fetch(input, init);
        }
      : runpod.fetch,
    wait: async () => {},
    ...rest,
    env,
  });
  const logs = readLogs(dir);
  assertLogsClean(logs, [...secrets(runpod), POD_RUNPOD_KEY]);
  return { code, lines, runpod, logs };
}

/** Every value the output must never show: pods' IDs, URLs and nonces, tokens, and the key. */
function secrets(runpod: FakeRunpod): string[] {
  const pods = [...runpod.pods.values()];
  return [
    KEY,
    ...pods.flatMap((pod) => [
      pod.id,
      `https://${pod.id}-8080.proxy.runpod.net`,
      pod.env.CODEMAN_NONCE ?? "",
      pod.env.CODEMAN_NONCE ? adminToken(KEY, pod.env.CODEMAN_NONCE) : "",
    ]),
    ...runpod.bearers.map((bearer) => bearer.token),
  ].filter((value) => value !== "");
}

/** Checks that no line but a mask shows a secret, and that each was masked before its use. */
function assertNothingLeaks(lines: readonly string[], runpod: FakeRunpod, actions = true): void {
  for (const secret of secrets(runpod)) {
    // The runner reads a mask command, and never shows it. A pod's URL is known only once the
    // pod runs, and is masked then.
    if (actions && !secret.startsWith("https://")) {
      assert.ok(lines.includes(`::add-mask::${secret}`), "A secret was not masked.");
    }
    for (const line of lines) {
      if (actions && line.startsWith("::add-mask::")) continue;
      assert.ok(!line.includes(secret), `A line shows a secret: ${line}`);
    }
  }
  if (!actions) assert.ok(!lines.some((line) => line.startsWith("::")));
  if (actions) {
    for (const { token, printed } of runpod.bearers) {
      assert.ok(printed.includes(`::add-mask::${token}`), "A token was used before its mask.");
    }
    assert.equal(lines[0], `::add-mask::${KEY}`);
  }
  for (const line of lines) {
    assert.match(line, /^(::add-mask::\S+|\[pod-check\] [a-z0-9.-]+( [a-z0-9_]+=("[^"]*"|\S+))*)$/);
  }
}

/** The check's own pods, which must all be terminated. */
function assertAllTerminated(runpod: FakeRunpod): void {
  for (const pod of runpod.pods.values()) {
    if (pod.env.CODEMAN_ORGANIZATION !== OWNER) continue;
    assert.equal(pod.status, "TERMINATED", "A pod of the check was left running.");
  }
}

function line(lines: readonly string[], event: string): string {
  const found = lines.find((one) => one.startsWith(`[pod-check] ${event} `));
  assert.ok(found, `No line for ${event} in:\n${lines.join("\n")}`);
  return found;
}

describe("the pod check", () => {
  test("serves on Ollama then vLLM, prints only allowlisted values, and terminates both pods", async () => {
    const { code, lines, runpod } = await run(["--gpu=NVIDIA RTX A5000"]);
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual(runpod.unexpected, []);
    assert.equal(runpod.pods.size, 2);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    for (const engine of ["ollama", "vllm"]) {
      for (const step of ["start", "bootstrap", "health", "fit", "chat", "end"]) {
        assert.match(line(lines, `${engine}.${step}`), / result=pass/);
      }
    }
    assert.match(line(lines, "gateway"), new RegExp(`result=pass commit=${TEST_COMMIT}`));
    assert.match(
      line(lines, "ollama.bootstrap"),
      /result=pass node=v24\.22\.1 node_match=true gateway_sha256_match=true command=true image=true node_spec=true gateway_spec=true gateway_answered=true gateway_version=2/,
    );
    assert.match(line(lines, "ollama.fit"), /gpu_memory_gb=24 size_gb=1.2 vram_gb=1.2/);
    assert.match(line(lines, "vllm.fit"), /cache_tokens=1717000 concurrency=52.4/);
    assert.match(line(lines, "ollama.chat"), /http_status=200 answered=true completion_tokens=2/);
    assert.match(line(lines, "cleanup"), /result=pass pods=2 leftover_pods=0/);
    assert.match(line(lines, "done"), /result=pass/);
  });

  test("gives each pod the bootstrap with the gateway at the run's commit", async () => {
    const { runpod } = await run(["--checks=ollama"]);
    const [pod] = runpod.pods.values();
    assert.equal(pod?.command[0], "/bin/sh");
    assert.equal(
      pod?.env.CODEMAN_BOOTSTRAP_GATEWAY_URL,
      `https://raw.githubusercontent.com/codenergy-dev/codeman/${TEST_COMMIT}/dist/gateway.js`,
    );
    assert.equal(pod?.env.CODEMAN_ORGANIZATION, OWNER);
  });

  test("fails the bootstrap when the gateway runs on another Node.js or another file", async () => {
    for (const [fake, field] of [
      [{ node: "v24.21.0" }, /node=v24\.21\.0 node_match=false gateway_sha256_match=true/],
      [{ gatewaySha256: "b".repeat(64) }, /node_match=true gateway_sha256_match=false/],
    ] as const) {
      const { code, lines, runpod } = await run(["--checks=ollama"], fake);
      assert.equal(code, 1);
      const bootstrap = line(lines, "ollama.bootstrap");
      assert.match(bootstrap, /result=fail/);
      assert.match(bootstrap, field);
      assertAllTerminated(runpod);
      assertNothingLeaks(lines, runpod);
    }
  });

  test("prints no mask outside GitHub Actions, and no secret either", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], {}, { actions: false });
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod, false);
  });

  test("terminates the pods when a check fails, and exits 1", async () => {
    const { code, lines, runpod } = await run([], { chatStatus: 500 });
    assert.equal(code, 1);
    assert.match(line(lines, "ollama.chat"), /result=fail http_status=500 answered=false/);
    assert.match(line(lines, "cleanup"), /result=pass pods=2/);
    assert.match(line(lines, "done"), /result=fail/);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
  });

  test("terminates a pod whose start fails", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], { podsFail: true });
    assert.equal(code, 1);
    assert.match(
      line(lines, "ollama.start"),
      /result=fail error=Error reason="The pod was failed before it served." .* pods=1 replacements=0$/,
    );
    assert.equal(runpod.pods.size, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
  });

  test("keeps each pod's log before it ends, scrubbed again, and prints only its file's line", async () => {
    const requests: string[] = [];
    const { code, lines, runpod, logs } = await run(
      ["--gpu=NVIDIA RTX A5000"],
      {},
      { observe: (url) => requests.push(url.pathname) },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod);
    assert.deepEqual([...logs.keys()], ["ollama-1.log", "vllm-2.log"]);
    // One fetch per pod, before its termination, though the cleanup terminates it again.
    assert.equal(requests.filter((path) => path === "/admin/log").length, 2);
    for (const [engine, file] of [
      ["ollama", "ollama-1.log"],
      ["vllm", "vllm-2.log"],
    ] as const) {
      const text = logs.get(file) as string;
      assert.match(text, /\[codeman\] Gateway listening on port 8080\.\n/);
      assert.match(text, /\[codeman\] Pod \[hidden\] at \[hidden\], nonce \[hidden\]\.\n/);
      // Runpod's key, the admin token and the run's credential, which the fake gateway left there.
      assert.ok((text.match(/Bearer \[hidden\] ✓/g) ?? []).length >= 3, text);
      // Then the pod's history, and Runpod's system log, scrubbed too, without the line that
      // prints the environment.
      const [logged = "", system = ""] = text.split(SYSTEM_HEADING);
      const [gateway = "", history] = logged.split(HISTORY_HEADING);
      assert.equal(history, "  0 s  running\n");
      assert.equal(
        system,
        [
          "2026-12-12T10:00:00Z  Pulling image docker.io/vllm/vllm-openai",
          "2026-12-12T10:00:01Z  Pod [hidden] placed on a host",
          "2026-12-12T10:00:03Z  Digest: sha256:0123",
          "2026-12-12T10:00:04Z  start container",
          "(1 line left out: they looked like environment variables or a key.)",
          "",
        ].join("\n"),
      );
      const count = gateway.split("\n").filter((one) => one !== "").length;
      assert.equal(
        line(lines, `${engine}.log`),
        `[pod-check] ${engine}.log result=pass file=${file} lines=${count} system_lines=4`,
      );
      assert.ok(
        lines.indexOf(line(lines, `${engine}.log`)) < lines.indexOf(line(lines, `${engine}.end`)),
      );
    }
    // The job's log shows none of the pods' lines.
    assert.ok(!lines.some((one) => one.includes("Gateway listening") || one.includes("Bearer")));
  });

  test("scrubs a secret the gateway's log holds, though the gateway did not", async () => {
    const { code, lines, runpod, logs } = await run(["--checks=ollama"], {
      podLog: {
        text: (pod) =>
          `run ${pod.env.CODEMAN_NONCE} key ${KEY} admin ${adminToken(KEY, pod.env.CODEMAN_NONCE ?? "")}\n`,
      },
    });
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod);
    assert.ok(
      logs
        .get("ollama-1.log")
        ?.startsWith(`run [hidden] key [hidden] admin [hidden]\n${RAN_HISTORY}${SYSTEM_HEADING}`),
    );
  });

  test("writes no log without a logs directory, and asks for none", async () => {
    const requests: string[] = [];
    const { code, lines, logs } = await run(
      ["--checks=ollama"],
      {},
      { logs: false, observe: (url) => requests.push(url.pathname) },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(logs.size, 0);
    assert.ok(!requests.includes("/admin/log"));
    assert.ok(!lines.some((one) => one.includes(".log ")));
  });

  test("a log it cannot fetch writes why, and the check goes on", async () => {
    const refused = await run(["--checks=ollama"], { podLog: { status: 500 } });
    assert.equal(refused.code, 0, refused.lines.join("\n"));
    // Only a 503 is asked again.
    assert.equal(refused.runpod.podLogRequests, 1);
    assertNothingLeaks(refused.lines, refused.runpod);
    assert.ok(
      refused.logs
        .get("ollama-1.log")
        ?.startsWith(
          `The pod check could not fetch this pod's log: its gateway answered 500.\n${RAN_HISTORY}${SYSTEM_HEADING}`,
        ),
    );
    assert.equal(
      line(refused.lines, "ollama.log"),
      "[pod-check] ollama.log result=unavailable file=ollama-1.log http_status=500 system_lines=4",
    );
    const lost = await run(["--checks=ollama"], { podLog: { unreachable: true } });
    assert.equal(lost.code, 0, lost.lines.join("\n"));
    assertNothingLeaks(lost.lines, lost.runpod);
    assert.ok(
      lost.logs
        .get("ollama-1.log")
        ?.startsWith(
          `The pod check could not fetch this pod's log: fetch failed for [url]\n${RAN_HISTORY}${SYSTEM_HEADING}`,
        ),
    );
    assert.equal(
      line(lost.lines, "ollama.log"),
      "[pod-check] ollama.log result=unavailable file=ollama-1.log system_lines=4",
    );
  });

  test("keeps the log of a pod whose start failed, which explains why", async () => {
    const { code, lines, runpod, logs } = await run(["--checks=vllm"], {
      startFailure: "`Qwen/Qwen2.5-0.5B-Instruct` does not fit the GPU.",
    });
    assert.equal(code, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    assert.deepEqual([...logs.keys()], ["vllm-1.log"]);
    assert.match(logs.get("vllm-1.log") as string, /\[codeman\] Ready\./);
    assert.match(line(lines, "vllm.log"), /result=pass file=vllm-1.log lines=\d+/);
  });

  /** A clock that the check's waits move, from a fixed time, for Runpod's states. */
  const runpodClock = () => {
    let at = Date.parse("2026-12-12T12:00:00Z");
    return {
      now: () => new Date(at),
      wait: async (ms: number) => {
        at += ms;
      },
    };
  };
  /** A pod that provisions for 5 s, then starts, and runs from `runs` ms, if it does. */
  const runpodStates = (runs?: number): FakeRunpodState[] => [
    { status: "PROVISIONING", at: 0 },
    { status: "STARTING", at: 5_000 },
    ...(runs === undefined ? [] : [{ status: "RUNNING" as const, at: runs }]),
  ];

  test("each start line on Runpod gives the length of each of its states, in Runpod's words", async () => {
    const clock = runpodClock();
    const { code, lines } = await run(
      ["--checks=ollama", "--gpu=NVIDIA RTX A5000"],
      { now: clock.now, runpodStates: [runpodStates(60_000)] },
      { now: clock.now, wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.match(
      line(lines, "ollama.start"),
      / create_s=\S+ provisioning_s=10 starting_s=50 replacements=0 gateway_s=60 serve_s=\S+$/,
    );
  });

  test("a Runpod pod still starting past the image's budget is replaced, and the new one serves", async () => {
    const clock = runpodClock();
    const { code, lines, runpod, logs } = await run(
      ["--checks=ollama", "--gpu=NVIDIA RTX A5000"],
      { now: clock.now, runpodStates: [runpodStates(), runpodStates(60_000)] },
      { now: clock.now, wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod);
    assertAllTerminated(runpod);
    assert.equal(runpod.pods.size, 2);
    const [first, second] = [...runpod.pods.values()];
    assert.equal(second?.env.CODEMAN_NONCE, first?.env.CODEMAN_NONCE);
    // Each state's length over both pods: 10 s and 6 min 40 s, the first replaced at 6 min 50 s
    // from its creation, its gateway silent, then 10 s and 50 s; the second pod's gateway first
    // answered 60 s after its creation.
    assert.match(
      line(lines, "ollama.start"),
      /result=pass .* provisioning_s=20 starting_s=450 replacements=1 gateway_s=60 serve_s=\S+$/,
    );
    // The pod given up costs its 6 min 50 s at 0.27 USD an hour, in the run's cost.
    const end = /cost_usd=(\S+) replaced_cost_usd=(\S+) /.exec(line(lines, "ollama.end"));
    assert.ok(end, line(lines, "ollama.end"));
    assert.equal(Number(end[2]), 0.031);
    assert.equal(Number(end[1]), Math.round((0.0123 + 0.03075) * 1000) / 1000);
    assert.match(line(lines, "cleanup"), / pods=2 leftover_pods=0$/);
    // The pod given up never ran: its file lists its states and its replacement, then its system
    // log, which shows its pull.
    assert.equal(
      logs.get("ollama-1.log"),
      [
        "This pod never ran: it was last seen starting (pulling its image and starting its container).",
        "",
        "Each read that changed its phase or progress, timed from its creation:",
        "         0 s  provisioning",
        "        10 s  starting",
        "  6 min 50 s  replaced (pod 2 of 4)",
        "",
        SYSTEM_HEADING.slice(1, -1),
        "2026-12-12T10:00:00Z  Pulling image docker.io/vllm/vllm-openai",
        "2026-12-12T10:00:01Z  Pod [hidden] placed on a host",
        "2026-12-12T10:00:03Z  Digest: sha256:0123",
        "2026-12-12T10:00:04Z  start container",
        "(1 line left out: they looked like environment variables or a key.)",
        "",
      ].join("\n"),
    );
    assert.equal(
      lines.filter((one) => one.startsWith("[pod-check] ollama.log "))[0],
      "[pod-check] ollama.log result=unavailable file=ollama-1.log reason=never-ran system_lines=4",
    );
    assert.match(logs.get("ollama-2.log") as string, /\[codeman\] Ready\.\n/);
    // Codeman reads the first pod's once, 2 minutes after its creation, then the check reads each.
    assert.deepEqual(runpod.systemLogReads, [first?.id, first?.id, second?.id]);
  });

  test("a Runpod pod whose layers all wait is replaced 2 minutes after its creation", async () => {
    const clock = runpodClock();
    const { code, lines, runpod, logs } = await run(
      ["--checks=ollama", "--gpu=NVIDIA RTX A5000"],
      {
        now: clock.now,
        runpodStates: [[{ status: "RUNNING", at: 0 }]],
        runpodGatewayAt: [undefined, 75_000],
        systemLog: {
          lines: (pod) =>
            pod.rank === 1
              ? pullLog(true)(pod)
              : [
                  "e21023191ed2 Already exists",
                  "4f4fb700ef54 Pulling fs layer",
                  "4f4fb700ef54 Waiting",
                  "create container: still fetching image docker.io/ollama/ollama",
                ],
        },
      },
      { now: clock.now, wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod);
    assertAllTerminated(runpod);
    assert.equal(runpod.pods.size, 2);
    assert.match(line(lines, "ollama.start"), /result=pass .* replacements=1 gateway_s=80 /);
    assert.match(
      logs.get("ollama-1.log") as string,
      /\n {2}2 min {2}replaced \(pod 2 of 4\)\n[\s\S]*4f4fb700ef54 Waiting\n/,
    );
  });

  test("a Runpod start whose 4 pods all start too slowly is unavailable, each pod terminated", async () => {
    const clock = runpodClock();
    const { code, lines, runpod, logs } = await run(
      ["--checks=ollama", "--gpu=NVIDIA RTX A5000"],
      { now: clock.now, runpodStates: [runpodStates()] },
      { now: clock.now, wait: clock.wait },
    );
    assert.equal(code, 1);
    assertNothingLeaks(lines, runpod);
    assertAllTerminated(runpod);
    assert.equal(runpod.pods.size, 4);
    assert.match(
      line(lines, "ollama.start"),
      /result=unavailable error=PodUnavailable message="Pod \[hidden\] found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 6 min 50 s." .* pods=4 provisioning_s=40 starting_s=1600 replacements=3$/,
    );
    assert.match(line(lines, "cleanup"), /result=pass pods=4 leftover_pods=0$/);
    assert.deepEqual(
      [...logs.keys()],
      ["ollama-1.log", "ollama-2.log", "ollama-3.log", "ollama-4.log"],
    );
    for (const file of logs.values()) assert.match(file, /^This pod never ran: /);
    // Every pod's 6 min 50 s count in the run's pods' cost: 27 min 20 s at 0.27 USD an hour.
    assert.match(line(lines, "done"), / pods_cost_usd=0\.123$/);
  });

  /** A Runpod system log's lines of a pull, at their seconds from the pod's creation. */
  const pullLog =
    (pulled: boolean) =>
    (pod: { createdAt: string }): { line: string; ts: string }[] => {
      const at = (seconds: number) =>
        new Date(Date.parse(pod.createdAt) + seconds * 1000).toISOString();
      return [
        { ts: at(2), line: "e21023191ed2 Pulling fs layer" },
        { ts: at(3), line: "e21023191ed2 Downloading" },
        { ts: at(9), line: "4f4fb700ef54 Downloading" },
        { ts: at(40), line: "create container: still fetching image docker.io/ollama/ollama" },
        ...(pulled
          ? [
              { ts: at(60), line: "e21023191ed2 Extracting" },
              { ts: at(70), line: "4f4fb700ef54 Pull complete" },
              { ts: at(71), line: "e21023191ed2 Pull complete" },
              { ts: at(72), line: "start container for docker.io/ollama/ollama: begin" },
            ]
          : []),
      ];
    };

  test("a Runpod pod running from its first read whose gateway stays silent is replaced, and the system log times the pull", async () => {
    const clock = runpodClock();
    const { code, lines, runpod, logs } = await run(
      ["--checks=ollama", "--gpu=NVIDIA RTX A5000"],
      {
        now: clock.now,
        // Runpod says running from the creation, as on 2026-12-14 (decision 32).
        runpodStates: [[{ status: "RUNNING", at: 0 }]],
        runpodGatewayAt: [undefined, 75_000],
        systemLog: { lines: (pod) => pullLog(pod.rank === 1)(pod) },
      },
      { now: clock.now, wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaks(lines, runpod);
    assertAllTerminated(runpod);
    assert.equal(runpod.pods.size, 2);
    // No state but running to measure; the second pod's gateway first answered at its first read
    // past 75 s.
    assert.match(
      line(lines, "ollama.start"),
      /result=pass .* create_s=0 replacements=1 gateway_s=80 serve_s=490$/,
    );
    // The first pod's 6 min 50 s at 0.27 USD an hour.
    assert.match(line(lines, "ollama.end"), / replaced_cost_usd=0\.031 /);
    const logLines = lines.filter((one) => one.startsWith("[pod-check] ollama.log "));
    // Still pulling when it was replaced: the pull's start, but no end and no container.
    assert.equal(
      logLines[0],
      "[pod-check] ollama.log result=unavailable file=ollama-1.log http_status=502 system_lines=4 pull_start_s=3",
    );
    assert.match(
      logLines[1] ?? "",
      /^\[pod-check\] ollama\.log result=pass file=ollama-2\.log lines=\d+ system_lines=8 pull_start_s=3 pull_s=71 container_start_s=72$/,
    );
    assert.equal(logLines.length, 2);
    assert.match(
      logs.get("ollama-1.log") as string,
      /\n {2}6 min 50 s {2}replaced \(pod 2 of 4\)\n/,
    );
  });

  test("a system log's pull and container's start, in seconds from the pod's creation", () => {
    const created = Date.parse("2026-12-15T00:01:51.500Z");
    const log = pullLog(true)({ createdAt: new Date(created).toISOString() });
    assert.deepEqual(pullFields(log, created), {
      pull_start_s: 3,
      pull_s: 71,
      container_start_s: 72,
    });
    // A time at the line's start, when the stream gives none apart, as in the pod's file.
    assert.deepEqual(
      pullFields(
        [
          { line: "2026-12-15T00:01:55Z  e21023191ed2 Downloading" },
          { line: "2026-12-15T00:03:03Z  e21023191ed2 Pull complete" },
          { line: "2026-12-15T00:03:04Z  start container for docker.io/vllm/vllm-openai: begin" },
        ],
        created,
      ),
      { pull_start_s: 3.5, pull_s: 71.5, container_start_s: 72.5 },
    );
    // An image the host had: no pull, only the container's start.
    assert.deepEqual(
      pullFields(
        [{ ts: "2026-12-15T00:02:01.500Z", line: "start container for docker.io/x: begin" }],
        created,
      ),
      { pull_start_s: undefined, pull_s: undefined, container_start_s: 10 },
    );
    // A pull whose layers' ends are past the last lines kept: its end is the container's start.
    assert.deepEqual(
      pullFields(
        [
          { ts: "2026-12-15T00:02:31.500Z", line: "create container: still fetching image x" },
          { ts: "2026-12-15T00:03:01.500Z", line: "start container for x: begin" },
        ],
        created,
      ),
      { pull_start_s: undefined, pull_s: 70, container_start_s: 70 },
    );
    assert.deepEqual(
      pullFields([{ line: "Pulling image x" }, { line: "start container" }], created),
      {
        pull_start_s: undefined,
        pull_s: undefined,
        container_start_s: undefined,
      },
    );
  });

  test("a system log Runpod refuses, or that cannot be reached, writes why in the pod's file", async () => {
    for (const [systemLog, why] of [
      [{ status: 500 }, "Runpod GET /pods/.../logs failed with 500: Error No logs."],
      [{ unreachable: true }, "fetch failed for [url]"],
    ] as const) {
      const { code, lines, runpod, logs } = await run(["--checks=ollama"], { systemLog });
      assert.equal(code, 0, lines.join("\n"));
      assertNothingLeaks(lines, runpod);
      const text = logs.get("ollama-1.log") as string;
      assert.ok(
        text.endsWith(
          `${SYSTEM_HEADING}The pod check could not read this pod's system log: ${why}\n`,
        ),
        text,
      );
      assert.match(
        line(lines, "ollama.log"),
        /^\[pod-check\] ollama.log result=pass file=ollama-1.log lines=\d+$/,
      );
    }
  });

  test("prints the GPU it chose, and the catalog's availability, before each pod", async () => {
    const { lines } = await run([]);
    assert.match(
      line(lines, "ollama.gpu"),
      /^\[pod-check\] ollama.gpu result=pass gpu="NVIDIA RTX A4000" cloud=secure price_per_hour_usd=0.27 memory_gb=24 availability=HIGH data_centers=2 data_centers_with_room=1 candidates=16 eligible=16 no_room=0 missing=0 over_cap=0$/,
    );
    assert.match(
      line(lines, "ollama.start"),
      /result=pass engine=ollama model=qwen2.5:0.5b attempt=1 gpu="NVIDIA RTX A4000" cloud=secure price_per_hour_usd=0.27 memory_gb=24 availability=HIGH data_centers=2 data_centers_with_room=1 create_s=\S+ replacements=0 gateway_s=\S+ serve_s=\S+$/,
    );
    // Runpod says no phase on a pod's way to running: the line measures none.
    assert.match(
      line(lines, "vllm.start"),
      /attempt=1 gpu="NVIDIA RTX A4000" cloud=secure .*create_s=\S+ replacements=0 gateway_s=\S+ serve_s=\S+$/,
    );
  });

  test("takes the cheapest GPU type with room, across both clouds", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], {
      catalog: {
        "NVIDIA RTX A4000": {
          secure: { price: 0.25, availability: "HIGH" },
          community: { price: 0.17, availability: "LOW" },
        },
        "NVIDIA RTX A5000": {
          secure: { price: 0.27, availability: "HIGH" },
          community: { price: 0.16, availability: "MEDIUM" },
        },
      },
    });
    assert.equal(code, 0, lines.join("\n"));
    const [pod] = runpod.pods.values();
    assert.equal(pod?.gpu, "NVIDIA RTX A5000");
    assert.equal(pod?.cloud, "community");
    assert.match(
      line(lines, "ollama.gpu"),
      /gpu="NVIDIA RTX A5000" cloud=community price_per_hour_usd=0.16 .*candidates=16 eligible=4 no_room=0 missing=12 over_cap=0/,
    );
    assert.match(line(lines, "ollama.start"), /result=pass .*cloud=community/);
    assertNothingLeaks(lines, runpod);
  });

  test("skips GPU types without room, unknown to the catalog, or over the cost cap", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], {
      catalog: {
        "NVIDIA RTX A4000": { secure: { price: 0.2, availability: "NONE" }, community: null },
        "NVIDIA RTX A4500": { secure: { price: 2.5, availability: "HIGH" }, community: null },
        "NVIDIA L4": {
          secure: { price: 0.4, availability: "HIGH" },
          community: { price: 0.3, availability: "HIGH" },
        },
      },
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.match(
      line(lines, "ollama.gpu"),
      /result=pass gpu="NVIDIA L4" cloud=community price_per_hour_usd=0.3 .*candidates=16 eligible=2 no_room=1 missing=12 over_cap=1/,
    );
    assert.equal([...runpod.pods.values()][0]?.gpu, "NVIDIA L4");
  });

  test("creates nothing when no GPU type has room", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], { availability: "NONE" });
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 0);
    assert.match(
      line(lines, "ollama.gpu"),
      /result=unavailable candidates=16 eligible=0 no_room=16 missing=0 over_cap=0 reason="No GPU type of the list has room now."/,
    );
    assert.ok(!lines.some((one) => one.startsWith("[pod-check] ollama.start")));
  });

  test("tries the next GPU type when Runpod has no room after all", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama", "--community=false"], {
      catalog: {
        "NVIDIA RTX A4000": { secure: { price: 0.2, availability: "HIGH" } },
        "NVIDIA RTX A5000": { secure: { price: 0.3, availability: "HIGH" } },
      },
      createError: ({ gpu }) =>
        gpu === "NVIDIA RTX A4000"
          ? { status: 400, detail: "There are no longer any instances available." }
          : undefined,
    });
    assert.equal(code, 0, lines.join("\n"));
    const starts = lines.filter((one) => one.startsWith("[pod-check] ollama.start "));
    assert.equal(starts.length, 2);
    assert.match(
      starts[0] ?? "",
      /result=unavailable error=PodUnavailable http_status=400 message=".*no longer any instances available.*" engine=ollama model=qwen2.5:0.5b attempt=1 gpu="NVIDIA RTX A4000" cloud=secure/,
    );
    assert.match(starts[1] ?? "", /result=pass .*attempt=2 gpu="NVIDIA RTX A5000" cloud=secure/);
    assert.equal(runpod.pods.size, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
  });

  test("gives up after a few GPU types without room, and an explicit one gets no other", async () => {
    const noRoom = () => ({ status: 400, detail: "There are no instances available." });
    const auto = await run(["--checks=ollama"], { createError: noRoom });
    assert.equal(auto.code, 1);
    const starts = auto.lines.filter((one) => one.startsWith("[pod-check] ollama.start "));
    assert.equal(starts.length, 3);
    assert.match(starts[2] ?? "", /result=unavailable .*attempt=3/);
    const explicit = await run(["--checks=ollama", "--gpu=NVIDIA L4"], { createError: noRoom });
    assert.equal(explicit.code, 1);
    const one = explicit.lines.filter((line) => line.startsWith("[pod-check] ollama.start "));
    assert.equal(one.length, 1);
    assert.match(one[0] ?? "", /attempt=1 gpu="NVIDIA L4" cloud=secure/);
    assert.match(line(explicit.lines, "ollama.gpu"), /candidates=2 eligible=2/);
  });

  test("limits the candidates to Secure Cloud without community", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama", "--community=false"], {
      catalog: {
        "NVIDIA RTX A4000": {
          secure: { price: 0.25, availability: "HIGH" },
          community: { price: 0.1, availability: "HIGH" },
        },
      },
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.ok(runpod.catalogReads.every((read) => read.endsWith(" secure")));
    assert.equal([...runpod.pods.values()][0]?.cloud, "secure");
    assert.match(line(lines, "ollama.gpu"), /cloud=secure .*candidates=8 eligible=1/);
    assert.match(line(lines, "inputs"), /community=false/);
  });

  test("keeps the whole run under its cost cap, counting a pod that still runs", async () => {
    // At 1.2 USD an hour, one pod for the run's hour fits; two at once do not.
    const { code, lines, runpod } = await run([], { hourly: 1.2, terminateFails: true });
    assert.equal(code, 1);
    assert.match(line(lines, "ollama.start"), /result=pass/);
    assert.match(
      line(lines, "vllm.gpu"),
      /result=fail .*eligible=0 no_room=0 missing=0 over_cap=16/,
    );
    assert.equal(runpod.pods.size, 1);
    assert.match(line(lines, "cleanup"), /result=fail/);
  });

  test("unfit: takes only GPU types far below the K/V cache it asks", async () => {
    for (const gpu of CANDIDATES.unfit) {
      assert.ok((GPU_MEMORY_GB[gpu] ?? Infinity) * 2 < UNFIT_KV_GB, gpu);
    }
    const { code, lines, runpod } = await run(["--checks=unfit"], {
      catalog: {
        "NVIDIA RTX A4000": { memory: 80, secure: { price: 0.1, availability: "HIGH" } },
        "NVIDIA L4": { memory: 24, secure: { price: 0.4, availability: "HIGH" } },
      },
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.match(line(lines, "unfit.gpu"), /gpu="NVIDIA L4" .*eligible=1 .*too_large=1/);
    assert.equal(runpod.pods.size, 0, "refused before any pod");
    assert.match(line(lines, "unfit"), /result=pass .*attempt=1 gpu="NVIDIA L4" .*pods=0/);
  });

  test("a 400 while the catalog lists room fails the start, with Runpod's detail cleaned", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], {
      createError: (spec) => {
        const nonce = spec.env.CODEMAN_NONCE ?? "";
        return {
          status: 400,
          detail: `env refused: ${KEY} ${adminToken(KEY, nonce)} ${nonce} at https://example.com/x`,
        };
      },
    });
    assert.equal(code, 1);
    const start = line(lines, "ollama.start");
    assert.match(
      start,
      /^\[pod-check\] ollama.start result=fail error=PodUnavailable http_status=400/,
    );
    assert.match(start, /env refused: \[hidden\] \[hidden\] \[hidden\] at \[url\]/);
    assert.match(
      start,
      /reason="Runpod refused the creation with 400 while its catalog listed room/,
    );
    assert.ok(!start.includes(KEY));
    assertNothingLeaks(lines, runpod);
  });

  test("Runpod's own words for no room stay unavailable, though the catalog listed room", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], {
      createError: () => ({
        status: 400,
        detail:
          "There are no longer any instances available with the requested specifications. Please refresh and try again.",
      }),
    });
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 0);
    const start = line(lines, "ollama.start");
    assert.match(start, /result=unavailable error=PodUnavailable http_status=400/);
    assert.match(start, /availability=HIGH/);
    assert.ok(!start.includes("reason="));
  });

  test("terminates a pod whose creation's answer was lost, from its pool", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], { loseCreateAnswer: true });
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 1);
    assert.match(line(lines, "cleanup"), /result=pass pods=1/);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
  });

  test("terminates the pod when interrupted mid-start, and starts no other", async () => {
    const stop = new AbortController();
    const { code, lines, runpod } = await run(
      [],
      { onCreate: () => stop.abort() },
      { signal: stop.signal },
    );
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 1);
    assert.match(line(lines, "ollama"), /result=stopped reason="The run was interrupted."/);
    assert.ok(!lines.some((one) => one.startsWith("[pod-check] vllm")));
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
  });

  test("terminates an earlier run's leftover pod, and never another organization's", async () => {
    const lines: string[] = [];
    const runpod = new FakeRunpod(lines);
    const leftover = runpod.addPod({ CODEMAN_ORGANIZATION: OWNER, CODEMAN_POOL: `${OWNER}-1-1` });
    const theirs = runpod.addPod({ CODEMAN_ORGANIZATION: "acme", CODEMAN_POOL: "acme" });
    const code = await podCheck({
      argv: ["--checks=ollama"],
      env: { CODEMAN_RUNPOD_API_KEY: KEY, GITHUB_SHA: TEST_COMMIT, GITHUB_RUN_ID: "2" },
      write: (one) => lines.push(one),
      git: () => "",
      fetch: runpod.fetch,
      wait: async () => {},
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(leftover.status, "TERMINATED");
    assert.equal(theirs.status, "RUNNING");
    assert.match(line(lines, "cleanup"), /leftover_pods=1/);
    assertNothingLeaks(lines, runpod, false);
  });

  test("blocked: a release the policy blocks starts no pod", async () => {
    const { code, lines, runpod } = await run(["--checks=blocked"], {
      ollamaAdvisory: "GHSA-fccc-8m69-8r78",
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(runpod.pods.size, 0);
    assert.match(
      line(lines, "blocked"),
      /result=pass error=ReleaseBlocked advisories=GHSA-fccc-8m69-8r78 pods=0/,
    );
  });

  test("blocked: fails when the policy lets the release pass, and creates no pod", async () => {
    const { code, lines, runpod } = await run(["--checks=blocked"]);
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 0);
    assert.match(
      line(lines, "blocked"),
      /result=fail error=Error reason="The release policy did not block the release." pods=0/,
    );
  });

  test("unfit: Codeman's estimate refuses the model before any pod, with the fit's message", async () => {
    const { code, lines, runpod } = await run(["--checks=unfit"]);
    assert.equal(code, 0, lines.join("\n"));
    const unfit = line(lines, "unfit");
    assert.match(
      unfit,
      /result=pass engine=vllm model=Qwen\/Qwen2.5-0.5B-Instruct error=FitRefused message="`Qwen\/Qwen2.5-0.5B-Instruct` does not fit the GPU with 256 parallel requests and a context of 32768 tokens, by Codeman's estimate, so no pod was created: its K\/V cache needs 96.00 GiB/,
    );
    assert.match(unfit, / pods=0 /);
    assert.equal(runpod.pods.size, 0);
    assert.match(line(lines, "done"), /result=pass .*pods_cost_usd=0$/);
    assertNothingLeaks(lines, runpod);
  });

  test("unfit: a model the estimate cannot count fails the check, though the gateway refuses it", async () => {
    const { code, lines, runpod } = await run(["--checks=unfit"], {
      modelConfig: { ...QWEN25_05B_CONFIG, kv_lora_rank: 512 },
      startFailure:
        "`Qwen/Qwen2.5-0.5B-Instruct` does not fit the GPU with 256 parallel requests and a context of 32768 tokens: vLLM's K/V cache holds 52.40 of them (1717000 tokens).",
    });
    assert.equal(code, 1);
    assert.match(line(lines, "unfit"), /result=fail .*error=PodStartFailure .* pods=1 /);
    assertAllTerminated(runpod);
  });

  test("refuses GPU types above the cost cap before any pod", async () => {
    const { code, lines, runpod } = await run(["--checks=ollama"], { hourly: 2.5 });
    assert.equal(code, 1);
    assert.equal(runpod.pods.size, 0);
    assert.match(
      line(lines, "ollama.gpu"),
      /result=fail candidates=16 eligible=0 no_room=0 missing=0 over_cap=16 reason="No GPU type with room fits the run's cost cap of 2 USD: lower the max minutes, or raise the max USD."/,
    );
  });

  test("refuses a wrong input before any request, without repeating it", async () => {
    const { code, lines, runpod } = await run(["--gpu=::set-env name=X::1"]);
    assert.equal(code, 2);
    assert.equal(runpod.bearers.length, 0);
    assert.ok(!lines.join("\n").includes("set-env"));
    assert.match(line(lines, "inputs"), /result=fail reason="The GPU type must be auto, or one of/);
  });

  test("--cleanup terminates every pod of the check, and no other", async () => {
    const lines: string[] = [];
    const runpod = new FakeRunpod(lines);
    const ours = runpod.addPod({ CODEMAN_ORGANIZATION: OWNER, CODEMAN_POOL: `${OWNER}-9-1` });
    const theirs = runpod.addPod({ CODEMAN_ORGANIZATION: "acme" });
    const code = await podCheck({
      argv: ["--cleanup"],
      env: { CODEMAN_RUNPOD_API_KEY: KEY },
      write: (one) => lines.push(one),
      git: () => "",
      fetch: runpod.fetch,
    });
    assert.equal(code, 0);
    assert.equal(ours.status, "TERMINATED");
    assert.equal(theirs.status, "RUNNING");
    assert.deepEqual(lines, ["[pod-check] cleanup result=pass pods=1"]);
  });
});

const SALAD_KEY = "salad_TESTKEY0123456789abcdefghijklmn";
const SALAD_ENV = {
  CODEMAN_SALAD_API_KEY: SALAD_KEY,
  CODEMAN_SALAD_ORGANIZATION: SALAD_ORGANIZATION,
  CODEMAN_SALAD_PROJECT: SALAD_PROJECT,
};

/** Runs the check against a fake Salad, with the workflow's environment for Salad. */
async function saladRun(
  argv: string[],
  fake: FakeOptions = {},
  now?: () => Date,
  more: Partial<CheckOptions> = {},
) {
  const lines: string[] = [];
  const salad = new FakeRunpod(lines, fake);
  const dir = logsDir();
  const code = await podCheck({
    ...more,
    ...(now ? { now } : {}),
    argv: ["--provider=salad", ...argv],
    env: {
      ...SALAD_ENV,
      GITHUB_SHA: TEST_COMMIT,
      GITHUB_ACTIONS: "true",
      CODEMAN_POD_CHECK_LOGS_DIR: dir,
    },
    write: (line) => lines.push(line),
    git: () => {
      throw new Error("No git in tests.");
    },
    fetch: salad.fetch,
    wait: more.wait ?? (async () => {}),
  });
  const logs = readLogs(dir);
  assertLogsClean(logs, saladHidden(salad));
  return { code, lines, salad, logs };
}

/** What no line and no pod's log may show on Salad. */
function saladHidden(salad: FakeRunpod): string[] {
  return [
    SALAD_KEY,
    SALAD_ORGANIZATION,
    SALAD_PROJECT,
    ...[...salad.pods.values()].flatMap((pod) => [
      pod.id,
      `${pod.id}.salad.cloud`,
      pod.env.CODEMAN_NONCE ?? "",
      pod.env.CODEMAN_NONCE ? adminToken(SALAD_KEY, pod.env.CODEMAN_NONCE) : "",
    ]),
    ...salad.bearers.map((bearer) => bearer.token),
  ].filter((value) => value !== "");
}

/**
 * Checks that no line but a mask shows the Salad key, its organization and project, a group's
 * name or address, a nonce or a token; and that each was masked before its use.
 */
function assertNothingLeaksOnSalad(lines: readonly string[], salad: FakeRunpod): void {
  const pods = [...salad.pods.values()];
  const hidden = [
    SALAD_KEY,
    SALAD_ORGANIZATION,
    SALAD_PROJECT,
    ...pods.flatMap((pod) => [
      pod.id,
      `${pod.id}.salad.cloud`,
      ...(pod.salad?.machines ?? []),
      pod.env.CODEMAN_NONCE ?? "",
      pod.env.CODEMAN_NONCE ? adminToken(SALAD_KEY, pod.env.CODEMAN_NONCE) : "",
    ]),
    ...salad.bearers.map((bearer) => bearer.token),
  ].filter((value) => value !== "");
  for (const secret of hidden) {
    for (const line of lines) {
      if (line.startsWith("::add-mask::")) continue;
      assert.ok(!line.includes(secret), `A line shows a secret: ${line}`);
    }
  }
  for (const value of [SALAD_KEY, SALAD_ORGANIZATION, SALAD_PROJECT]) {
    assert.ok(lines.slice(0, 3).includes(`::add-mask::${value}`), "Not masked first.");
  }
  for (const { token, printed } of salad.bearers) {
    assert.ok(printed.includes(`::add-mask::${token}`), "A token was used before its mask.");
  }
  for (const line of lines) {
    assert.match(line, /^(::add-mask::\S+|\[pod-check\] [a-z0-9.-]+( [a-z0-9_]+=("[^"]*"|\S+))*)$/);
  }
}

/** The `minCudaVersion` of the check's own catalog reads, each GPU type on both clouds. */
function checkReads(runpod: FakeRunpod): (string | null)[] {
  const reads = runpod.catalogCudas.slice(0, CANDIDATES.generate.length * 2);
  assert.equal(reads.length, CANDIDATES.generate.length * 2);
  return reads;
}

describe("the generate check", () => {
  /** The generator files, with a model of each kind. */
  const files = () =>
    fakeGeneratorFiles({
      models: {
        "Wan-AI/Wan2.2-TI2V-5B-Diffusers": { kind: "video", family: "diffusers" },
        "ACE-Music/acestep-v15-xl-turbo-diffusers": { kind: "music", family: "diffusers" },
      },
    });

  test("makes a file of each kind on a group's pod, with vLLM asleep meanwhile, and prints the measures", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=image,video,speech,music,3d"],
      {},
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual(runpod.unexpected, []);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    const [pod] = runpod.pods.values();
    // A 24 GB GPU, vLLM's image, the group's generators, and vLLM's sleep mode, the default.
    assert.equal(pod?.gpu, "NVIDIA RTX A5000");
    assert.equal(pod?.env.CODEMAN_ENGINE, "vllm");
    assert.equal(pod?.env.CODEMAN_VLLM_SWAP, undefined);
    assert.equal(pod?.env.CODEMAN_GENERATORS_SWAP, "1");
    assert.deepEqual(JSON.parse(pod?.env.CODEMAN_GENERATORS ?? "{}").models.sort(), [
      "ACE-Music/acestep-v15-xl-turbo-diffusers",
      "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
      "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
      // TripoSR's background removal, a helper of its family.
      "ZhengPeng7/BiRefNet",
      "black-forest-labs/FLUX.2-klein-4B",
      "stabilityai/TripoSR",
    ]);
    // vLLM's sleep and the cheap settings are the defaults.
    assert.match(
      line(lines, "inputs"),
      /kinds=image,video,speech,music,3d engine=vllm settings=cheap vllm_swap=sleep$/,
    );
    assert.match(
      line(lines, "generate.start"),
      /result=pass engine=vllm model=Qwen\/Qwen2.5-0.5B-Instruct settings=cheap vllm_swap=sleep .* disk_gb=\d+ /,
    );
    // The generators' torch and vLLM's image need CUDA 13.0: every catalog read asks it.
    assert.ok(checkReads(runpod).every((cuda) => cuda === "13.0"));
    assert.match(line(lines, "generate.install"), /result=pass install_s=/);
    assert.match(
      line(lines, "generate.warm"),
      /^.*result=pass http_status=200 .* chat_s=[\d.]+ engine=vllm$/,
    );
    for (const [kind, format] of [
      ["image", "webp"],
      ["video", "mp4"],
      ["speech", "opus"],
      ["music", "opus"],
      ["3d", "glb"],
    ]) {
      assert.match(
        line(lines, `generate.${kind}`),
        new RegExp(
          `result=pass kind=${kind} model=\\S+ format=${format} bytes=\\d+ generate_s=[\\d.]+ swaps=true unload_s=4.2 server_start_s=21.5 load_s=35.1 run_s=12.3 gpu_before_mib=900 gpu_peak_mib=14336 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=24576 host_memory_before_mib=3072 host_memory_peak_mib=19456 vllm_swap_way=sleep gpu_after_unload_mib=900 engine_load_s=48.7 gpu_after_load_mib=21504 chat_http_status=200`,
        ),
      );
    }
    // The cheap settings, and the image made before as the 3D model's source.
    const jobs = [...runpod.jobs.values()];
    assert.deepEqual(
      jobs.map((job) => job.task),
      ["image", "video", "speech", "music", "3d"],
    );
    assert.deepEqual(jobs[1]?.body, {
      model: "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
      task: "video",
      prompt: "A red apple rolls slowly across a white table, soft studio light.",
      width: 640,
      height: 352,
      frames: 25,
      fps: 12,
      steps: 20,
      seed: 1,
    });
    assert.equal(jobs[2]?.body.format, "opus");
    assert.equal(jobs[4]?.image, true);
    assert.match(line(lines, "generate.end"), /result=pass/);
    assert.match(line(lines, "done"), /result=pass/);
  });

  test("asks hosts with the memory the generators need, and reads only GPU types that have them", async () => {
    // Wan2.2's 34.2 GB of files, vLLM's 4.5 GiB of processes and 2 GiB: 41.18 GB, rounded up, the
    // least the pod may ask, side by side. On a 24 GB GPU, its services swap: the fake Hugging
    // Face's 0.99 GB of vLLM's weights more, while it sleeps.
    const sized = () =>
      fakeGeneratorFiles({
        models: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": { kind: "video", family: "diffusers" } },
        sizes: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 34_201_418_400 },
      });
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=video"],
      {},
      { generatorFiles: sized },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.match(line(lines, "generate.gpu"), / host_memory_gb=42$/);
    assert.match(line(lines, "generate.start"), / disk_gb=\d+ host_memory_gb=43 /);
    assert.ok(
      runpod.catalogRams.slice(0, CANDIDATES.generate.length * 2).every((ram) => ram === "42"),
    );
    assert.equal([...runpod.pods.values()][0]?.minRamPerGpu, 43);
    // On Ollama, its model is out while a generator runs: 36.35 GB.
    const ollama = await run(
      ["--checks=generate", "--generate-kinds=video", "--generate-engine=ollama"],
      {},
      { generatorFiles: sized },
    );
    assert.match(line(ollama.lines, "generate.gpu"), / host_memory_gb=37$/);

    // No GPU type has hosts with that memory: no pod.
    const short = await run(
      ["--checks=generate", "--generate-kinds=video"],
      { hostMemoryGb: 32 },
      { generatorFiles: sized },
    );
    assert.equal(short.code, 1);
    assert.equal(short.runpod.pods.size, 0);
    assert.match(
      line(short.lines, "generate.gpu"),
      /result=unavailable candidates=\d+ eligible=0 no_room=(\d+) .*host_memory_gb=42 reason="No GPU type of the list has room now on hosts with 42 GB of memory."/,
    );
  });

  test("a job the host's memory failed is the infrastructure's failure, naming the limit", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=image,video"],
      { generators: { hostMemoryJobs: true } },
      { generatorFiles: files },
    );
    assert.equal(code, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    assert.match(
      line(lines, "generate.video"),
      /^\[pod-check\] generate.video result=infrastructure kind=video model=Wan-AI\/Wan2.2-TI2V-5B-Diffusers error=HostMemory host_memory_limit_gib=31.5 message="The job failed on the pod: its host ran out of memory. The host ran out of memory \(its limit: 31.5 GiB\) .*" generate_s=[\d.]+ swaps=true unload_s=4.2 .* gpu_peak_mib=14336 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=24576 host_memory_before_mib=3072 host_memory_peak_mib=19456 .* reason="The host ran out of memory while the generator loaded or ran: the host's fault, not Codeman's."$/,
    );
    // Each kind still runs.
    assert.match(line(lines, "generate.image"), /result=infrastructure kind=image /);
    assert.match(line(lines, "done"), /result=infrastructure/);
  });

  test("a job the host's GPU failed is the infrastructure's failure, with the job's measures", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=image,video"],
      { generators: { hostGpuJobs: true } },
      { generatorFiles: files },
    );
    assert.equal(code, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    assert.match(
      line(lines, "generate.video"),
      /^\[pod-check\] generate.video result=infrastructure kind=video model=Wan-AI\/Wan2.2-TI2V-5B-Diffusers error=HostGpuUnusable message="The job failed on the pod: its host's GPU stopped working\. The host's GPU failed while .* \(AcceleratorError: CUDA error: unspecified launch failure\), and still fails: a fault of this host, .*" generate_s=[\d.]+ swaps=true unload_s=4.2 server_start_s=21.5 load_s=35.1 run_s=12.3 gpu_before_mib=900 gpu_peak_mib=14336 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=24576 host_memory_before_mib=3072 host_memory_peak_mib=19456 vllm_swap_way=sleep .* reason="The GPU failed the job, then a check in a new process: the host's fault, not Codeman's."$/,
    );
    // Each kind still runs.
    assert.match(line(lines, "generate.image"), /result=infrastructure kind=image /);
    assert.match(line(lines, "done"), /result=infrastructure/);
  });

  test("a job the host's memory failed at what Codeman asked is a failure, naming the limit and the ask", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=video"],
      { generators: { memoryEstimateJobs: true } },
      { generatorFiles: files },
    );
    assert.equal(code, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    assert.match(
      line(lines, "generate.video"),
      /^\[pod-check\] generate.video result=fail kind=video model=Wan-AI\/Wan2.2-TI2V-5B-Diffusers error=MemoryEstimate host_memory_limit_gib=46.6 host_memory_asked_gb=37 message="The job failed on the pod: its host ran out of the memory Codeman asked for it\. The host ran out of memory at its limit of 46\.6 GiB, above the 37 GB .*" generate_s=[\d.]+ swaps=true unload_s=4.2 .* gpu_peak_mib=14336 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=24576 host_memory_before_mib=3072 host_memory_peak_mib=19456 .* reason="The host ran out of the memory Codeman asked for while the generator loaded or ran: Codeman's estimate falls short, not the host's fault."$/,
    );
    assert.match(line(lines, "done"), /result=fail/);
  });

  test("a job refused before its model loaded, or that took more to make room, says so", async () => {
    for (const [memoryEstimateJobs, found] of [
      [
        false,
        /result=infrastructure kind=video .*error=HostMemory host_memory_limit_gib=31.5 message=".* before Wan-AI\/\S+ loaded: .*" .* reason="The host ran out of memory before the generator loaded: the host's fault, not Codeman's."$/,
      ],
      [
        true,
        /result=fail kind=video .*error=MemoryEstimate host_memory_limit_gib=46.6 host_memory_asked_gb=37 .* reason="The host ran out of the memory Codeman asked for before the generator loaded: Codeman's estimate falls short, not the host's fault."$/,
      ],
    ] as const) {
      const { code, lines } = await run(
        ["--checks=generate", "--generate-kinds=video"],
        { generators: { hostMemoryAction: "refused", memoryEstimateJobs } },
        { generatorFiles: files },
      );
      assert.equal(code, 1);
      const refused = line(lines, "generate.video");
      assert.match(refused, found);
      assert.match(
        refused,
        / host_memory_need_mib=34665 host_memory_room_mib=33000 host_memory_action=refused /,
      );
    }
    const { code, lines } = await run(
      ["--checks=generate", "--generate-kinds=video"],
      { generators: { hostMemoryAction: "engine-out" } },
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.match(line(lines, "generate.video"), /result=pass .* host_memory_action=engine-out /);
  });

  test("restarts vLLM when asked, and fails when a job fails, terminating the pod", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-kinds=3d", "--vllm-swap=restart"],
      { generators: { failJobs: true } },
      { generatorFiles: files },
    );
    assert.equal(code, 1);
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    const [pod] = runpod.pods.values();
    assert.equal(pod?.env.CODEMAN_VLLM_SWAP, "restart");
    assert.match(
      line(lines, "generate.3d"),
      /result=fail kind=3d model=stabilityai\/TripoSR error=GenerationError message="The job failed on the pod: The pipeline ran out of memory."/,
    );
    // No image was asked: the 3D model's source is the check's own.
    assert.equal([...runpod.jobs.values()][0]?.image, true);
    assert.match(line(lines, "done"), /result=fail/);
  });

  test("stops at a third stage that failed, and at a kind the manifest lacks", async () => {
    const failed = await run(
      ["--checks=generate"],
      { generators: { state: "failed" } },
      { generatorFiles: files },
    );
    assert.equal(failed.code, 1);
    assertAllTerminated(failed.runpod);
    assert.match(
      line(failed.lines, "generate.install"),
      /result=fail reason="The pod's third stage failed: see the pod's log."/,
    );
    assert.equal(failed.runpod.jobs.size, 0);

    const lacking = await run(
      ["--checks=generate", "--generate-kinds=video"],
      {},
      {
        generatorFiles: () => fakeGeneratorFiles(),
      },
    );
    assert.equal(lacking.code, 1);
    assert.equal(lacking.runpod.pods.size, 0);
    assert.match(
      line(lacking.lines, "generate.start"),
      /result=fail reason="The generators' manifest has no model of kind video."/,
    );
  });

  test("waits through a gateway that misses its status now and then, not 5 times in a row", async () => {
    // The pod's start reads the status too, before the check waits.
    const start = ["preparing", "preparing", "preparing"] as const;
    const missed = [503, 503, 503, 503, "preparing"] as const;
    const through = await run(
      ["--checks=generate", "--generate-kinds=image"],
      { generators: { statuses: [...start, ...missed, ...missed] } },
      { generatorFiles: files },
    );
    assert.equal(through.code, 0);
    assert.match(line(through.lines, "generate.install"), /result=pass/);

    const silent = await run(
      ["--checks=generate", "--generate-kinds=image"],
      { generators: { statuses: [...start, 503, 503, 503, 503, 403] } },
      { generatorFiles: files },
    );
    assert.equal(silent.code, 1);
    assertAllTerminated(silent.runpod);
    assert.match(
      line(silent.lines, "generate.install"),
      /result=fail reason="The gateway did not answer its status 5 times in a row." http_status=403 pod_status=running/,
    );
  });

  test("on Ollama: its model swaps with keep_alive 0, vLLM's swap ignored, on a host with CUDA 13.0", async () => {
    const { code, lines, runpod } = await run(
      [
        "--checks=generate",
        "--generate-engine=ollama",
        "--generate-kinds=image,3d",
        "--vllm-swap=restart",
      ],
      {},
      // Without peaks, the services swap whatever the GPU.
      { generatorFiles: files, generatorPeaks: {} },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    const [pod] = runpod.pods.values();
    assert.equal(pod?.env.CODEMAN_ENGINE, "ollama");
    assert.equal(pod?.env.CODEMAN_MODEL, "qwen2.5:0.5b");
    assert.equal(pod?.env.CODEMAN_VLLM_SWAP, undefined);
    assert.match(pod?.image ?? "", /ollama/);
    // The generators' torch needs CUDA 13.0, though Ollama does not.
    assert.ok(checkReads(runpod).every((cuda) => cuda === "13.0"));
    assert.match(line(lines, "inputs"), / engine=ollama settings=cheap vllm_swap=ignored$/);
    assert.match(line(lines, "generate.start"), /result=pass engine=ollama model=qwen2.5:0.5b /);
    assert.ok(!line(lines, "generate.start").includes("vllm_swap"));
    assert.match(line(lines, "generate.image"), /result=pass kind=image .* chat_http_status=200/);
    assert.ok(!line(lines, "generate.image").includes("vllm_swap_way"));
  });

  test("default settings: only each task's required parameters, on a 32 GB GPU for a video", async () => {
    const { code, lines, runpod } = await run(
      [
        "--checks=generate",
        "--generate-settings=default",
        "--generate-kinds=image,video,speech,music,3d",
      ],
      {},
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertAllTerminated(runpod);
    const [pod] = runpod.pods.values();
    // At the same price as the 24 GB ones, preferred first.
    assert.equal(pod?.gpu, "NVIDIA GeForce RTX 5090");
    assert.match(
      line(lines, "generate.gpu"),
      / memory_gb=32 .* preferred_memory_gb=32 host_memory_gb=7$/,
    );
    assert.match(line(lines, "inputs"), / settings=default /);
    assert.deepEqual(
      [...runpod.jobs.values()].map(({ body, image }) => [body, image]),
      [
        [
          {
            model: "black-forest-labs/FLUX.2-klein-4B",
            task: "image",
            prompt: "A red apple on a white table, soft studio light.",
          },
          false,
        ],
        [
          {
            model: "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
            task: "video",
            prompt: "A red apple rolls slowly across a white table, soft studio light.",
          },
          false,
        ],
        [
          {
            model: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
            task: "speech",
            text: "Codeman checks its speech generator.",
            format: "opus",
          },
          false,
        ],
        [
          {
            model: "ACE-Music/acestep-v15-xl-turbo-diffusers",
            task: "music",
            prompt: "Calm solo piano, slow tempo.",
            format: "opus",
          },
          false,
        ],
        [{ model: "stabilityai/TripoSR", task: "3d" }, true],
      ],
    );
  });

  test("default settings without a video keep the cheapest GPU of 24 GB or more", async () => {
    const { code, lines, runpod } = await run(
      ["--checks=generate", "--generate-settings=default", "--generate-kinds=image"],
      {
        catalog: {
          "NVIDIA RTX A5000": { memory: 24, secure: { price: 0.27, availability: "HIGH" } },
          "NVIDIA GeForce RTX 5090": { memory: 32, secure: { price: 0.69, availability: "HIGH" } },
        },
      },
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.equal([...runpod.pods.values()][0]?.gpu, "NVIDIA RTX A5000");
    assert.ok(!line(lines, "generate.gpu").includes("preferred_memory_gb"));
  });

  test("side by side: on a pod whose services coexist, a chat runs during each job", async () => {
    const GIB = 2 ** 30;
    // Peaks of the test's own, so that the table's next measures change nothing here.
    const generatorPeaks = {
      "black-forest-labs/FLUX.2-klein-4B": 8 * GIB,
      "stabilityai/TripoSR": 6 * GIB,
    };
    const order: string[] = [];
    const { code, lines, runpod } = await run(
      [
        "--checks=generate",
        "--generate-kinds=image,3d",
        "--gpu=NVIDIA RTX PRO 6000 Blackwell Server Edition",
      ],
      { hourly: 1.89, generators: { gpuTotalMib: 97_887 } },
      {
        generatorFiles: files,
        generatorPeaks,
        observe: (url, method) => {
          if (/\/(generators\/jobs|chat\/completions)/.test(url.pathname)) {
            order.push(`${method} ${url.pathname.replace(/[0-9a-f]{32}/, "<id>")}`);
          }
        },
      },
    );
    assert.equal(code, 0, lines.join("\n"));
    assertAllTerminated(runpod);
    assertNothingLeaks(lines, runpod);
    const [pod] = runpod.pods.values();
    // `open-key` found that they coexist, and gives the gateway what they need: the image's
    // peak beside what TripoSR holds while idle.
    assert.equal(pod?.env.CODEMAN_GENERATORS_SWAP, "0");
    assert.equal(pod?.env.CODEMAN_GENERATORS_PEAK_BYTES, String(8 * GIB + 3_957 * 2 ** 20));
    for (const kind of ["image", "3d"]) {
      const made = line(lines, `generate.${kind}`);
      assert.match(
        made,
        /result=pass .* swaps=false chat_during_job_s=[\d.]+ chat_during_job_http_status=200 server_start_s=21.5 load_s=35.1 run_s=12.3 gpu_before_mib=21504 gpu_peak_mib=35840 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=97887 host_memory_before_mib=3072 host_memory_peak_mib=19456$/,
      );
      assert.ok(!made.includes("unload_s") && !made.includes("chat_http_status"), made);
    }
    // The engine's first prompt, before any job; then each chat went once the job was queued,
    // before its output: none after it.
    assert.deepEqual(order, [
      "POST /v1/chat/completions",
      "POST /generators/jobs",
      "POST /v1/chat/completions",
      "GET /generators/jobs/<id>",
      "GET /generators/jobs/<id>/output",
      "DELETE /generators/jobs/<id>",
      "POST /generators/jobs",
      "POST /v1/chat/completions",
      "GET /generators/jobs/<id>",
      "GET /generators/jobs/<id>/output",
      "DELETE /generators/jobs/<id>",
    ]);
  });

  test("side by side: a chat or a job that fails during the job fails its line", async () => {
    const generatorPeaks = { "black-forest-labs/FLUX.2-klein-4B": 2 ** 33 };
    const options = {
      generatorFiles: files,
      generatorPeaks,
    };
    const chat = await run(
      ["--checks=generate", "--generate-engine=ollama"],
      { chatStatus: 500 },
      options,
    );
    assert.equal(chat.code, 1);
    assertAllTerminated(chat.runpod);
    assertNothingLeaks(chat.lines, chat.runpod);
    assert.equal([...chat.runpod.pods.values()][0]?.env.CODEMAN_GENERATORS_SWAP, "0");
    assert.match(
      line(chat.lines, "generate.image"),
      /result=fail kind=image .* swaps=false chat_during_job_s=[\d.]+ chat_during_job_http_status=500 .* gpu_memory_mib=24576 host_memory_before_mib=3072 host_memory_peak_mib=19456 reason="The engine did not answer a chat during the job."$/,
    );
    const job = await run(["--checks=generate"], { generators: { failJobs: true } }, options);
    assert.equal(job.code, 1);
    assert.match(
      line(job.lines, "generate.image"),
      /result=fail kind=image .* error=GenerationError .* swaps=false chat_during_job_s=[\d.]+ chat_during_job_http_status=200 server_start_s=21.5 .* gpu_peak_mib=35840 gpu_allocated_peak_mib=11264 gpu_reserved_peak_mib=12800 gpu_idle_mib=620 gpu_memory_mib=\d+ host_memory_before_mib=3072 host_memory_peak_mib=19456$/,
    );
  });

  test("an explicit 96 GB GPU reads the catalog alone, within the cap of 2 USD", async () => {
    const gpu = "NVIDIA RTX PRO 6000 Blackwell Server Edition";
    const { code, lines, runpod } = await run(
      ["--checks=generate", `--gpu=${gpu}`, "--community=false"],
      { hourly: 1.89 },
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    // The check's read, then Codeman's own, of its price and its hosts' CUDA.
    assert.ok(runpod.catalogReads.every((read) => read === `${gpu} secure`));
    assert.equal([...runpod.pods.values()][0]?.gpu, gpu);
    assert.match(line(lines, "generate.gpu"), / memory_gb=96 .*candidates=1 eligible=1 /);
    // `auto` never takes it.
    assert.ok(!CANDIDATES.generate.includes(gpu));
  });

  test("a GPU over the default cap of 2 USD runs when --max-usd raises it", async () => {
    const gpu = "NVIDIA RTX PRO 6000 Blackwell Server Edition";
    const argv = ["--checks=generate", `--gpu=${gpu}`, "--community=false"];
    const refused = await run(argv, { hourly: 2.69 }, { generatorFiles: files });
    assert.equal(refused.code, 1);
    assert.match(
      line(refused.lines, "generate.gpu"),
      /result=fail .*over_cap=1 host_memory_gb=7 reason="No GPU type with room fits the run's cost cap of 2 USD: lower the max minutes, or raise the max USD."/,
    );
    assert.equal(refused.runpod.pods.size, 0, "no pod is created over the cap");
    const raised = await run([...argv, "--max-usd=3"], { hourly: 2.69 }, { generatorFiles: files });
    assert.equal(raised.code, 0, raised.lines.join("\n"));
    assert.match(line(raised.lines, "inputs"), / max_minutes=60 max_usd=3 /);
    assert.match(line(raised.lines, "generate.gpu"), /result=pass .*price_per_hour_usd=2.69 /);
  });

  test("a host whose CUDA is too old ends the check as infrastructure, naming both versions", async () => {
    const started = await run(
      ["--checks=generate"],
      {
        startFailure:
          "The host's driver supports CUDA 12.4, older than the 13.0 that vLLM's image needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver.",
        startFailureCode: "host-cuda",
      },
      { generatorFiles: files },
    );
    assert.equal(started.code, 1);
    assertAllTerminated(started.runpod);
    assertNothingLeaks(started.lines, started.runpod);
    assert.match(
      line(started.lines, "generate.start"),
      /^\[pod-check\] generate.start result=infrastructure error=HostCudaTooOld host_cuda=12.4 needed_cuda=13.0 message="The host's driver supports CUDA 12.4, older than the 13.0 that vLLM's image needs: .*" reason="The host's driver supports CUDA 12.4, older than the 13.0 needed: the host's fault, not Codeman's." engine=vllm /,
    );
    assert.match(line(started.lines, "done"), /result=infrastructure/);

    const installed = await run(
      ["--checks=generate"],
      {
        generators: {
          state: "failed",
          failure:
            "The host's driver supports CUDA 12.8, older than the 13.0 that the generators' torch needs: a fault of this host.",
          failureCode: "host-cuda",
        },
      },
      { generatorFiles: files },
    );
    assert.equal(installed.code, 1);
    assertAllTerminated(installed.runpod);
    assert.match(
      line(installed.lines, "generate.install"),
      /result=infrastructure error=HostCudaTooOld host_cuda=12.8 needed_cuda=13.0 /,
    );
    assert.equal(installed.runpod.jobs.size, 0);
    assert.match(line(installed.lines, "generate.end"), /result=pass/);
    assert.match(line(installed.lines, "done"), /result=infrastructure/);

    // Another failure of the third stage stays Codeman's.
    const other = await run(
      ["--checks=generate"],
      {
        generators: {
          state: "failed",
          failure: "A wheel's SHA-256 differs.",
          failureCode: "other",
        },
      },
      { generatorFiles: files },
    );
    assert.match(line(other.lines, "generate.install"), /result=fail reason=/);
    assert.match(line(other.lines, "done"), /result=fail/);
  });

  test("a GPU Ollama cannot use ends the check as infrastructure, not as a fit to change", async () => {
    const failure =
      "Ollama found no GPU it could use on this host and loaded `qwen2.5:0.5b` (0.9 GB) in the host's memory instead, though the GPU has 25.8 GB (nvidia-smi failed: Command failed: nvidia-smi Failed to initialize NVML: Unknown Error): a fault of this host, not of the settings, so another attempt may land on a working host.";
    const reason =
      "reason=\"Ollama found no GPU it could use on the host: the host's fault, not Codeman's.\"";
    const generate = await run(
      ["--checks=generate", "--generate-engine=ollama"],
      { startFailure: failure, startFailureCode: "host-gpu" },
      { generatorFiles: files },
    );
    assert.equal(generate.code, 1);
    assertAllTerminated(generate.runpod);
    assertNothingLeaks(generate.lines, generate.runpod);
    assert.match(
      line(generate.lines, "generate.start"),
      new RegExp(
        `^\\[pod-check\\] generate.start result=infrastructure error=HostGpuUnusable message="Ollama found no GPU it could use on this host and loaded \`qwen2.5:0.5b\` .*Failed to initialize NVML: Unknown Error\\): a fault of this host, .*" ${reason} engine=ollama `,
      ),
    );
    assert.match(line(generate.lines, "done"), /result=infrastructure/);

    // The pod check's own Ollama start says the same.
    const served = await run(["--checks=ollama"], {
      startFailure: failure,
      startFailureCode: "host-gpu",
    });
    assert.equal(served.code, 1);
    assertAllTerminated(served.runpod);
    assert.match(
      line(served.lines, "ollama.start"),
      new RegExp(`result=infrastructure error=HostGpuUnusable .*${reason} engine=ollama `),
    );
    assert.match(line(served.lines, "done"), /result=infrastructure/);

    // Without the marker, the same words stay a start failure of the settings.
    const fit = await run(["--checks=ollama"], { startFailure: failure });
    assert.match(line(fit.lines, "ollama.start"), /result=fail error=PodStartFailure /);
  });

  test("generationParams: cheap settings, or only the required parameters", () => {
    assert.deepEqual(generationParams("video", "default"), {
      prompt: "A red apple rolls slowly across a white table, soft studio light.",
    });
    assert.deepEqual(generationParams("speech", "default"), {
      text: "Codeman checks its speech generator.",
    });
    assert.deepEqual(generationParams("3d", "default"), {});
    assert.deepEqual(generationParams("3d", "cheap"), { resolution: 128, seed: 1 });
  });

  test("keeps the group's pod's log", async () => {
    const { code, lines, logs } = await run(["--checks=generate"], {}, { generatorFiles: files });
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual([...logs.keys()], ["generate-1.log"]);
    assert.match(line(lines, "generate.log"), /result=pass file=generate-1.log lines=\d+/);
  });

  test("its own source image for the 3D model is a PNG", () => {
    assert.equal(sniff(objectPng()), "png");
  });
});

describe("the pod check on Salad", () => {
  test("serves on Ollama then vLLM, at High priority, on the cheapest class that fits", async () => {
    const { code, lines, salad } = await saladRun([]);
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual(salad.unexpected, []);
    assert.equal(salad.pods.size, 2);
    for (const pod of salad.pods.values()) {
      assert.equal(pod.gpu, "RTX 3090 (24 GB)");
      assert.equal(pod.salad?.priority, "high");
      assert.equal(pod.env.CODEMAN_ORGANIZATION, OWNER);
      assert.equal(pod.status, "TERMINATED");
    }
    assertNothingLeaksOnSalad(lines, salad);
    assert.match(
      line(lines, "inputs"),
      /result=pass provider=salad gpu=auto community=true checks=ollama,vllm max_minutes=120 /,
    );
    // Only the NVIDIA classes of 16 to 24 GB are read: not the 32 GB, 12 GB or AMD ones.
    assert.equal(new Set(salad.availabilityReads).size, 2);
    assert.match(
      line(lines, "ollama.gpu"),
      /^\[pod-check\] ollama.gpu result=pass gpu="RTX 3090 \(24 GB\)" cloud=community price_per_hour_usd=0.2 memory_gb=24 available_nodes=5 candidates=2 eligible=2 no_room=0 missing=0 over_cap=0$/,
    );
    for (const engine of ["ollama", "vllm"]) {
      for (const step of ["start", "bootstrap", "health", "fit", "chat", "end"]) {
        assert.match(line(lines, `${engine}.${step}`), / result=pass/);
      }
    }
    assert.match(line(lines, "cleanup"), /result=pass pods=2 leftover_pods=0/);
    assert.match(
      line(lines, "done"),
      /result=pass total_s=\S+ cost_usd=\S+ cost_basis=billed pods_cost_usd=/,
    );
    assert.match(line(lines, "ollama.end"), / cost_usd=\S+ cost_basis=billed estimate_usd=\S+ /);
  });

  test("keeps each pod's log, with Salad's key, names and addresses scrubbed", async () => {
    const { code, lines, salad, logs } = await saladRun([]);
    assert.equal(code, 0, lines.join("\n"));
    assertNothingLeaksOnSalad(lines, salad);
    assert.deepEqual([...logs.keys()], ["ollama-1.log", "vllm-2.log"]);
    for (const text of logs.values()) {
      assert.match(text, /\[codeman\] Pod \[hidden\] at \[hidden\], nonce \[hidden\]\.\n/);
      assert.ok(!text.includes(SALAD_KEY) && !text.includes(SALAD_ORGANIZATION));
    }
    assert.match(line(lines, "vllm.log"), /result=pass file=vllm-2.log lines=\d+/);
  });

  test("counts only the time Salad's instance runs, which Salad bills", async () => {
    // A clock that moves 60 s at each read; the instance runs 5 minutes after its creation.
    let at = Date.now();
    const clock = () => {
      at += 60_000;
      return new Date(at);
    };
    const { code, lines } = await saladRun(
      ["--checks=ollama"],
      { now: clock, salad: { runningSince: (created) => created + 300_000 } },
      clock,
    );
    assert.equal(code, 0, lines.join("\n"));
    const done = /cost_usd=(\S+) cost_basis=billed pods_cost_usd=(\S+)$/.exec(line(lines, "done"));
    assert.ok(done, line(lines, "done"));
    const [billed, bound] = [Number(done[1]), Number(done[2])];
    // At least the 5 minutes before it ran, at $0.20 per hour, are left out, and its run counts.
    assert.ok(bound - billed >= 0.0166, `${billed} vs ${bound}`);
    assert.ok(billed > 0, `${billed} vs ${bound}`);
  });

  test("falls back on the pod's whole life when Salad gives no running time", async () => {
    const { code, lines } = await saladRun(["--checks=ollama"], {
      salad: { runningSince: () => undefined },
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.match(line(lines, "done"), / cost_usd=\S+ cost_basis=upper_bound pods_cost_usd=/);
    assert.match(line(lines, "ollama.end"), / cost_basis=upper_bound /);
  });

  /** A clock that the check's waits move, from a fixed time, for Salad's phases. */
  const phaseClock = () => {
    let at = Date.parse("2026-12-11T12:00:00Z");
    return {
      now: () => new Date(at),
      wait: async (ms: number) => {
        at += ms;
      },
    };
  };
  /**
   * Waiting for a node 8 s, downloading the image to 6 min 40 s, within Ollama's 6 min 44 s for
   * its 3.37 GB, then `then`.
   */
  const downloads = (...then: FakeSaladPhase[]) => [
    { state: "allocating", at: 0 },
    // Fractions, as Salad's API gives them.
    { state: "downloading", at: 8_000, progress: 0 },
    { state: "downloading", at: 120_000, progress: 0.3 },
    { state: "downloading", at: 300_000, progress: 0.9 },
    ...then,
  ];
  /** A node that waits 30 s for a machine, then pulls 2% of the image and no more. */
  const stalls: FakeSaladPhase[] = [
    { state: "allocating", at: 0 },
    { state: "downloading", at: 30_000, progress: 0 },
    { state: "downloading", at: 90_000, progress: 0.02 },
  ];

  test("each start line gives the length of each of Salad's phases on the way to running", async () => {
    const clock = phaseClock();
    const phases = downloads({ state: "creating", at: 400_000 }, { state: "running", at: 500_000 });
    const { code, lines } = await saladRun([], { now: clock.now, salad: { phases } }, clock.now, {
      wait: clock.wait,
    });
    assert.equal(code, 0, lines.join("\n"));
    for (const engine of ["ollama", "vllm"]) {
      assert.match(
        line(lines, `${engine}.start`),
        / create_s=\S+ allocating_s=8 downloading_s=392 creating_s=100 reallocations=0 gateway_s=500 serve_s=\S+$/,
      );
    }
  });

  test("a slow node is reallocated, and the next one serves", async () => {
    const clock = phaseClock();
    const next: FakeSaladPhase[] = [
      { state: "allocating", at: 0 },
      { state: "downloading", at: 20_000, progress: 0 },
      { state: "downloading", at: 120_000, progress: 0.5 },
      { state: "creating", at: 200_000 },
      { state: "running", at: 260_000 },
    ];
    const { code, lines, salad } = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases: stalls, nodes: [next] } },
      clock.now,
      { wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(salad.pods.size, 1);
    // 2% after 5 minutes on the first node: moved at 5 min 30 s.
    assert.equal(salad.saladReallocations.length, 1);
    assert.match(
      line(lines, "ollama.start"),
      /result=pass .* allocating_s=50 downloading_s=480 creating_s=60 reallocations=1 gateway_s=590 serve_s=\S+$/,
    );
    // The node it only downloaded on billed nothing: the pod did not move as a lost node does.
    assert.match(line(lines, "ollama.end"), / cost_basis=billed /);
    assert.equal(lines.filter((one) => one.includes(".infrastructure ")).length, 0);
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("a pod whose 4 nodes all download too slowly is unavailable, and the check tries the next class", async () => {
    const clock = phaseClock();
    const { code, lines, salad, logs } = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases: stalls } },
      clock.now,
      { wait: clock.wait },
    );
    assert.equal(code, 1);
    // One pod on each of the two classes that fit, each moved 3 times.
    assert.equal(salad.pods.size, 2);
    assert.equal(salad.saladReallocations.length, 6);
    const starts = lines.filter((one) => one.startsWith("[pod-check] ollama.start "));
    assert.equal(starts.length, 2);
    for (const start of starts) {
      assert.match(
        start,
        /result=unavailable error=PodUnavailable message="Pod \[hidden\] found no node that downloads its image fast enough: 4 nodes, the last at 2% after 5 min." .* allocating_s=120 downloading_s=1200 pulling_progress=2 reallocations=3$/,
      );
    }
    // It never ran: its file lists each move among the reads.
    assert.equal(
      logs.get("ollama-1.log"),
      [
        "This pod never ran: it was last seen downloading its image (2%).",
        "",
        "Each read that changed its phase or progress, timed from its creation:",
        "          0 s  allocating",
        "         30 s  downloading 0%",
        "   1 min 30 s  downloading 2%",
        "   5 min 30 s  reallocated (node 2 of 4)",
        "   5 min 40 s  allocating",
        "        6 min  downloading 0%",
        "        7 min  downloading 2%",
        "       11 min  reallocated (node 3 of 4)",
        "  11 min 10 s  allocating",
        "  11 min 30 s  downloading 0%",
        "  12 min 30 s  downloading 2%",
        "  16 min 30 s  reallocated (node 4 of 4)",
        "  16 min 40 s  allocating",
        "       17 min  downloading 0%",
        "       18 min  downloading 2%",
        "",
      ].join("\n"),
    );
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("a start that ends while Salad creates the container measures each phase before", async () => {
    const clock = phaseClock();
    const { code, lines } = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases: downloads({ state: "creating", at: 400_000 }) } },
      clock.now,
      { wait: clock.wait },
    );
    assert.equal(code, 1);
    assert.match(
      line(lines, "ollama.start"),
      / reason="The pod did not serve within 25 minutes: it was still creating its container." .* pods=1 allocating_s=8 downloading_s=392 creating_s=1100 reallocations=0$/,
    );
  });

  test("a pod Salad gives no node is unavailable after 10 minutes, all of them allocating", async () => {
    const clock = phaseClock();
    const { lines, salad, logs } = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases: [{ state: "allocating", at: 0 }] } },
      clock.now,
      { wait: clock.wait },
    );
    assert.ok(salad.pods.size >= 1);
    assert.match(
      line(lines, "ollama.start"),
      /result=unavailable error=PodUnavailable message="Pod \[hidden\] got no machine within 10 minutes." .* allocating_s=600 reallocations=0$/,
    );
    // No pod got a machine: none was asked for its log, and each file says why.
    assert.equal(logs.size, salad.pods.size);
    for (const [file, text] of logs) {
      assert.equal(
        text,
        [
          "This pod never ran: it got no machine.",
          "",
          "Each read that changed its phase or progress, timed from its creation:",
          "  0 s  allocating",
          "",
        ].join("\n"),
      );
      assert.ok(
        lines.includes(`[pod-check] ollama.log result=unavailable file=${file} reason=never-ran`),
      );
    }
  });

  test("generate's start line gives Salad's phases too", async () => {
    const clock = phaseClock();
    const files = () =>
      fakeGeneratorFiles({
        models: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": { kind: "video", family: "diffusers" } },
      });
    const phases = downloads({ state: "creating", at: 400_000 }, { state: "running", at: 500_000 });
    const { code, lines } = await saladRun(
      ["--checks=generate"],
      { now: clock.now, salad: { phases } },
      clock.now,
      { wait: clock.wait, generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.match(
      line(lines, "generate.start"),
      / create_s=\S+ allocating_s=8 downloading_s=392 creating_s=100 reallocations=0 gateway_s=500 serve_s=\S+$/,
    );
  });

  test("a pod that ran keeps its history in its file too, after its gateway's log", async () => {
    const clock = phaseClock();
    const phases = downloads({ state: "creating", at: 400_000 }, { state: "running", at: 500_000 });
    const { code, lines, logs } = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases } },
      clock.now,
      { wait: clock.wait },
    );
    assert.equal(code, 0, lines.join("\n"));
    const [gateway = "", history] = (logs.get("ollama-1.log") as string).split(HISTORY_HEADING);
    assert.match(gateway, /\[codeman\] Ready\.\n$/);
    assert.equal(
      history,
      [
        "         0 s  allocating",
        "        10 s  downloading 0%",
        "       2 min  downloading 30%",
        "       5 min  downloading 90%",
        "  6 min 40 s  creating",
        "  8 min 20 s  running",
        "",
      ].join("\n"),
    );
    // Only the gateway's lines are counted.
    const count = gateway.split("\n").filter((one) => one !== "").length;
    assert.match(
      line(lines, "ollama.log"),
      new RegExp(`result=pass file=ollama-1.log lines=${count}$`),
    );
  });

  test("a log Salad's gateway answers 503 for is asked again for a minute, then kept", async () => {
    const clock = phaseClock();
    const phases = downloads({ state: "creating", at: 400_000 }, { state: "running", at: 500_000 });
    const busy = await saladRun(
      ["--checks=ollama"],
      { now: clock.now, salad: { phases }, podLog: { busy: 2 } },
      clock.now,
      { wait: clock.wait },
    );
    assert.equal(busy.code, 0, busy.lines.join("\n"));
    assert.equal(busy.salad.podLogRequests, 3);
    assert.match(line(busy.lines, "ollama.log"), /result=pass file=ollama-1.log lines=\d+$/);
    assert.match(busy.logs.get("ollama-1.log") as string, /\[codeman\] Ready\./);
    // Never ready: 7 requests 10 s apart, then the file says so, with the pod's history.
    const never = await saladRun(["--checks=ollama"], { podLog: { busy: 100 } });
    assert.equal(never.code, 0, never.lines.join("\n"));
    assert.equal(never.salad.podLogRequests, 7);
    assert.match(
      line(never.lines, "ollama.log"),
      /result=unavailable file=ollama-1.log http_status=503$/,
    );
    assert.ok(
      (never.logs.get("ollama-1.log") as string).startsWith(
        `The pod check could not fetch this pod's log: its gateway answered 503, asked 7 times 10 s apart.\n${HISTORY_HEADING}`,
      ),
    );
    assertNothingLeaksOnSalad(never.lines, never.salad);
  });

  test("a start the run's stop cuts short still prints its line, with its phases so far", async () => {
    const stop = new AbortController();
    const start = Date.parse("2026-12-11T12:00:00Z");
    let at = start;
    const now = () => new Date(at);
    const { code, lines, salad, logs } = await saladRun(
      ["--checks=ollama,vllm"],
      { now, salad: { phases: downloads() } },
      now,
      {
        signal: stop.signal,
        wait: async (ms) => {
          at += ms;
          // Stopped 4 minutes into the start, while the image downloads.
          if (at - start >= 240_000) stop.abort();
        },
      },
    );
    assert.equal(code, 1);
    assert.equal(salad.pods.size, 1);
    const cut = line(lines, "ollama.start");
    assert.match(
      cut,
      /^\[pod-check\] ollama.start result=stopped reason="The run was interrupted." engine=ollama model=qwen2.5:0.5b attempt=1 gpu="RTX 3090 \(24 GB\)" cloud=community .* pods=1 allocating_s=8 downloading_s=\d+ pulling_progress=\d+ reallocations=0$/,
    );
    assert.equal(lines.indexOf(cut) + 1, lines.indexOf(line(lines, "ollama")));
    assert.match(line(lines, "ollama"), /result=stopped reason="The run was interrupted."$/);
    assert.ok(!lines.some((one) => one.startsWith("[pod-check] vllm")));
    // Its file keeps its history, though it never ran.
    assert.match(
      logs.get("ollama-1.log") as string,
      /^This pod never ran: .*\n {2,}10 s {2}downloading 0%\n/s,
    );
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("an explicit GPU type takes the Salad classes of its model, whatever their memory", async () => {
    const [, rtx3090] = SALAD_CLASSES;
    const classes = [
      ...SALAD_CLASSES,
      // Cheaper, but another model: never taken for an RTX 3090.
      {
        ...(rtx3090 as FakeGpuClass),
        id: "0000f6-0000-4000-8000-000000000000",
        name: "RTX 3090 Ti (24 GB)",
        prices: [{ priority: "high", price: "0.050" }],
      },
    ];
    const large = await saladRun(["--checks=ollama", "--gpu=NVIDIA GeForce RTX 5090"], {
      salad: { classes },
    });
    assert.equal(large.code, 0, large.lines.join("\n"));
    // A 32 GB class, which `auto` never takes for Ollama, read alone.
    assert.equal([...large.salad.pods.values()][0]?.gpu, "RTX 5090 (32 GB)");
    assert.equal(large.salad.availabilityReads.length, 1);
    assert.match(line(large.lines, "inputs"), / gpu="NVIDIA GeForce RTX 5090" /);
    assert.match(
      line(large.lines, "ollama.gpu"),
      /result=pass gpu="RTX 5090 \(32 GB\)" .* classes="RTX 5090 \(32 GB\)" candidates=1 eligible=1 /,
    );
    assertNothingLeaksOnSalad(large.lines, large.salad);
    const exact = await saladRun(["--checks=ollama", "--gpu=NVIDIA GeForce RTX 3090"], {
      salad: { classes },
    });
    assert.equal(exact.code, 0, exact.lines.join("\n"));
    assert.equal([...exact.salad.pods.values()][0]?.gpu, "RTX 3090 (24 GB)");
    assert.match(line(exact.lines, "ollama.gpu"), / classes="RTX 3090 \(24 GB\)" candidates=1 /);
  });

  test("an explicit GPU type Salad lists no class of creates no pod, and says so", async () => {
    const { code, lines, salad } = await saladRun(["--checks=ollama,generate", "--gpu=NVIDIA L4"]);
    assert.equal(code, 1);
    assert.equal(salad.pods.size, 0);
    assert.equal(salad.availabilityReads.length, 0);
    for (const check of ["ollama", "generate"]) {
      assert.equal(
        line(lines, `${check}.gpu`),
        `[pod-check] ${check}.gpu result=fail reason="Salad lists no GPU class for NVIDIA L4."`,
      );
    }
    assert.ok(!lines.some((one) => one.includes(".start ")));
  });

  test("skips classes without nodes available at High priority", async () => {
    const { code, lines, salad } = await saladRun(["--checks=ollama"], {
      salad: { available: { "RTX 3090 (24 GB)": 0 } },
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.equal([...salad.pods.values()][0]?.gpu, "RTX 4090 (24 GB)");
    assert.match(
      line(lines, "ollama.gpu"),
      /gpu="RTX 4090 \(24 GB\)" .*available_nodes=5 candidates=2 eligible=1 no_room=1/,
    );
  });

  test("creates nothing when no class has nodes available", async () => {
    const { code, lines, salad } = await saladRun(["--checks=ollama"], {
      salad: { available: { "RTX 3090 (24 GB)": 0, "RTX 4090 (24 GB)": 0 } },
    });
    assert.equal(code, 1);
    assert.equal(salad.pods.size, 0);
    assert.match(line(lines, "ollama.gpu"), /result=unavailable candidates=2 eligible=0 no_room=2/);
  });

  test("a pod Salad moves to another node fails as infrastructure, not as Codeman", async () => {
    const { code, lines, salad } = await saladRun(["--checks=ollama"], {
      salad: { moveAtChat: true },
    });
    assert.equal(code, 1);
    assert.match(line(lines, "ollama.chat"), /result=fail http_status=502/);
    assert.match(line(lines, "ollama.infrastructure"), /result=infrastructure reason=/);
    assert.match(line(lines, "done"), /result=infrastructure/);
    assert.equal([...salad.pods.values()][0]?.status, "TERMINATED");
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("a failure on the same node stays Codeman's", async () => {
    const { code, lines } = await saladRun(["--checks=ollama"], { chatStatus: 500 });
    assert.equal(code, 1);
    assert.ok(!lines.some((one) => one.includes("infrastructure")));
    assert.match(line(lines, "done"), /result=fail/);
  });

  test("blocked and unfit run on Salad too", async () => {
    const blocked = await saladRun(["--checks=blocked"], { ollamaAdvisory: "GHSA-fccc-8m69-8r78" });
    assert.equal(blocked.code, 0, blocked.lines.join("\n"));
    assert.equal(blocked.salad.pods.size, 0);
    const unfit = await saladRun(["--checks=unfit"], {
      startFailure: "`Qwen/Qwen2.5-0.5B-Instruct` does not fit the GPU with 256 parallel requests.",
    });
    assert.equal(unfit.code, 0, unfit.lines.join("\n"));
    assert.match(
      line(unfit.lines, "unfit"),
      /result=pass .*gpu="RTX 3090 \(24 GB\)" cloud=community/,
    );
    assertNothingLeaksOnSalad(unfit.lines, unfit.salad);
  });

  test("generate: on the cheapest class of 24 GB or more, with disk for its generators", async () => {
    const files = () =>
      fakeGeneratorFiles({
        models: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": { kind: "video", family: "diffusers" } },
      });
    const cheap = await saladRun(["--checks=generate"], {}, undefined, { generatorFiles: files });
    assert.equal(cheap.code, 0, cheap.lines.join("\n"));
    assertNothingLeaksOnSalad(cheap.lines, cheap.salad);
    const [pod] = cheap.salad.pods.values();
    assert.equal(pod?.gpu, "RTX 3090 (24 GB)");
    assert.equal(pod?.status, "TERMINATED");
    // The 24 and 32 GB NVIDIA classes; not the 12 GB or AMD ones.
    assert.equal(new Set(cheap.salad.availabilityReads).size, 3);
    const disk = Number(/ disk_gb=(\d+) /.exec(line(cheap.lines, "generate.start"))?.[1]);
    const body = cheap.salad.saladBodies[0] as {
      container: { resources: { storage_amount: number } };
    };
    const storage = body.container.resources.storage_amount;
    assert.ok(disk > 80 && storage === disk * 1024 ** 3, `${disk} GB, ${storage} bytes`);
    assert.match(line(cheap.lines, "generate.image"), /result=pass/);
    assert.match(line(cheap.lines, "generate.end"), / cost_basis=billed estimate_usd=/);

    const video = await saladRun(
      ["--checks=generate", "--generate-settings=default", "--generate-kinds=video"],
      {},
      undefined,
      { generatorFiles: files },
    );
    assert.equal(video.code, 0, video.lines.join("\n"));
    assert.equal([...video.salad.pods.values()][0]?.gpu, "RTX 5090 (32 GB)");
  });

  test("generate: skips the classes whose containers cannot have the generators' host memory", async () => {
    const files = () =>
      fakeGeneratorFiles({
        models: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": { kind: "video", family: "diffusers" } },
        sizes: { "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 34_201_418_400 },
      });
    // 30 GB at most on the 24 GB classes, Salad's 60 GB on the RTX 5090's.
    const classes = SALAD_CLASSES.map((one) =>
      one.name.includes("5090") ? one : { ...one, max_ram: 30 * 1024 },
    );
    const { code, lines, salad } = await saladRun(
      ["--checks=generate", "--generate-kinds=video"],
      { salad: { classes } },
      undefined,
      { generatorFiles: files },
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.equal([...salad.pods.values()][0]?.gpu, "RTX 5090 (32 GB)");
    assert.match(line(lines, "generate.gpu"), /eligible=1 no_room=2 .*host_memory_gb=42$/);
    const body = salad.saladBodies[0] as { container: { resources: { memory: number } } };
    // 42 GB, since the video fits beside the 0.5B model on 32 GB, in Salad's MB rounded up to
    // whole GB.
    assert.equal(body.container.resources.memory, 40_960);
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("generate: creates no pod on a class whose disk the generators exceed", async () => {
    const { code, lines, salad } = await saladRun(
      ["--checks=generate"],
      {
        salad: {
          classes: SALAD_CLASSES.map((one) => ({ ...one, max_storage: 50 * 1024 ** 3 })),
        },
      },
      undefined,
      { generatorFiles: () => fakeGeneratorFiles() },
    );
    assert.equal(code, 1);
    assert.equal(salad.pods.size, 0);
    assert.match(
      line(lines, "generate.start"),
      /result=fail .*message="Salad offers at most 50 GB of disk on this GPU class, and the pod needs \d+ GB."/,
    );
  });

  test("generate: a host whose CUDA is too old is the infrastructure's failure", async () => {
    const { code, lines, salad } = await saladRun(
      ["--checks=generate"],
      {
        generators: {
          state: "failed",
          failure:
            "The host's driver supports CUDA 12.2, older than the 13.0 that the generators' torch needs: a fault of this host.",
          failureCode: "host-cuda",
        },
      },
      undefined,
      { generatorFiles: () => fakeGeneratorFiles() },
    );
    assert.equal(code, 1);
    assert.equal([...salad.pods.values()][0]?.status, "TERMINATED");
    assert.match(line(lines, "generate.install"), /result=infrastructure .*host_cuda=12.2/);
    assert.match(line(lines, "done"), /result=infrastructure/);
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("refuses Secure hosts only, more than 120 minutes, or a missing account, before any request", async () => {
    for (const [argv, env, reason] of [
      [["--community=false"], SALAD_ENV, /On Salad, community must be true/],
      [["--max-minutes=121"], SALAD_ENV, /from 15 to 120 on Salad/],
      [[], { ...SALAD_ENV, CODEMAN_SALAD_PROJECT: "" }, /CODEMAN_SALAD_PROJECT must hold/],
      [[], { ...SALAD_ENV, CODEMAN_SALAD_ORGANIZATION: "Acme Corp" }, /must hold Salad's names/],
      [[], { ...SALAD_ENV, CODEMAN_SALAD_API_KEY: "" }, /CODEMAN_SALAD_API_KEY must hold/],
    ] as const) {
      const lines: string[] = [];
      const salad = new FakeRunpod(lines);
      const code = await podCheck({
        argv: ["--provider=salad", ...argv],
        env: { ...env, GITHUB_SHA: TEST_COMMIT },
        write: (one) => lines.push(one),
        git: () => "",
        fetch: salad.fetch,
      });
      assert.equal(code, 2);
      assert.equal(salad.bearers.length, 0);
      assert.match(line(lines, "inputs"), reason);
    }
  });

  /** The command of a probe body, or none. */
  const commandOf = (body: Record<string, unknown>): string[] | undefined =>
    (body.container as { command?: string[] }).command;
  /** A fake Salad rule: refuses a command when `bad` says so. */
  const refusing = (bad: (command: string[]) => boolean): FakeOptions => ({
    salad: {
      refuse: (body) => {
        const command = commandOf(body);
        return command !== undefined && bad(command);
      },
    },
  });
  const chars = (command: string[]) => command.reduce((sum, item) => sum + item.length, 0);

  test("probe: takes the whole body stopped, deletes each group, starts no pod", async () => {
    const { code, lines, salad } = await saladRun(["--checks=probe"]);
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual(salad.unexpected, []);
    assert.equal(salad.saladBodies.length, 2);
    for (const body of salad.saladBodies) {
      assert.equal(body.autostart_policy, false);
      const container = body.container as { environment_variables: Record<string, string> };
      assert.equal(container.environment_variables.CODEMAN_ORGANIZATION, OWNER);
      assert.match(container.environment_variables.CODEMAN_POOL ?? "", /^codeman-pod-check-/);
    }
    assert.equal(new Set(salad.saladBodies.map((body) => body.name)).size, 2);
    // The whole body is the adapter's, as the ollama check would send it.
    const [full, bare] = salad.saladBodies as [Record<string, unknown>, Record<string, unknown>];
    const fullContainer = full.container as Record<string, unknown>;
    assert.equal(fullContainer.priority, "high");
    assert.ok(Array.isArray(fullContainer.command) && fullContainer.command.length > 1);
    assert.equal((full.networking as { port: number }).port, 8080);
    assert.equal(commandOf(bare), undefined);
    for (const pod of salad.pods.values()) {
      assert.equal(pod.salad?.started, false);
      assert.equal(pod.status, "TERMINATED");
    }
    assert.match(line(lines, "probe.gpu"), /result=pass gpu="RTX 3090 \(24 GB\)"/);
    assert.match(
      line(lines, "probe.full"),
      /^\[pod-check\] probe.full result=pass items=\d+ chars=\d+ http_status=201 deleted=true$/,
    );
    assert.match(line(lines, "probe.no-command"), / result=pass http_status=201 deleted=true$/);
    assert.match(line(lines, "probe"), /result=pass accepted=2 rejected=0 undeleted=0 cause=none$/);
    assert.match(line(lines, "cleanup"), /result=pass pods=0 leftover_pods=0/);
    assert.match(
      line(lines, "done"),
      /result=pass total_s=\S+ cost_usd=0 cost_basis=billed pods_cost_usd=0$/,
    );
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("probe: prints a refusal's problem, field by field, and never its other values", async () => {
    const { code, lines, salad } = await saladRun(
      ["--checks=probe"],
      refusing(() => true),
    );
    assert.equal(code, 1);
    // Only the body without a command was created.
    assert.equal(salad.pods.size, 1);
    assert.match(
      line(lines, "probe.full"),
      /^\[pod-check\] probe.full result=fail items=\d+ chars=\d+ http_status=400 message="One or more validation errors occurred. container.command: The command is not valid." keys=type,title,status,instance,errors,traceId type=https:\/\/tools.ietf.org\/html\/rfc9110#section-15.5.1 trace_id=withheld content_type=application\/json body_bytes=\d+$/,
    );
    assert.match(line(lines, "probe.no-command"), / result=pass http_status=201 deleted=true$/);
    assert.match(line(lines, "probe.base"), / result=fail items=3 chars=10 http_status=400 /);
    assert.match(
      line(lines, "probe"),
      /result=fail accepted=1 rejected=2 undeleted=0 cause=any-command reason="Salad refused every command, even \/bin\/sh -c :."$/,
    );
    assert.ok(!lines.some((one) => one.includes('traceId"') || one.includes("00-fake-trace")));
    assertNothingLeaksOnSalad(lines, salad);
  });

  /** The items the probe tries alone in the Ollama pod's command, by their content. */
  const probed = (command: string[]) =>
    command.flatMap((item, index) =>
      /\b(curl|wget|python3|openssl) +(-|s_client\b|dgst\b)/.test(item) ||
      index >= command.length - 2
        ? [index]
        : [],
    );
  const tokensOf = (item: string) => item.split(/\s+/).filter((text) => text !== "");

  test("probe: names the items, the tokens and the words Salad refuses", async () => {
    const { code, lines, salad } = await saladRun(["--checks=probe"], {
      salad: {
        refuse: (body) => (commandOf(body) ?? []).some((item) => /\bcurl\b/.test(item)),
        traceId: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-00",
      },
    });
    assert.equal(code, 1);
    const command = commandOf(salad.saladBodies[0] ?? {}) ?? [];
    const items = probed(command);
    assert.ok(items.length >= 6, items.join(","));
    const tried = lines.filter((one) => one.startsWith("[pod-check] probe.item "));
    assert.equal(tried.length, items.length);
    const curl = command.findIndex((item) => item.startsWith("curl -q "));
    assert.ok(items.includes(curl));
    assert.ok(
      tried.some((one) =>
        one.includes(` result=fail index=${curl} length=${command[curl]?.length} http_status=400 `),
      ),
    );
    // Each refusal prints its trace, which Salad's support can look up.
    assert.match(
      line(lines, "probe.full"),
      / trace_id=00-0123456789abcdef0123456789abcdef-0123456789abcdef-00 /,
    );
    // The curl item's tokens, printed by index and length only: `curl` alone.
    const tokens = tokensOf(command[curl] ?? "");
    const refusedTokens = tokens.flatMap((token, index) =>
      /\bcurl\b/.test(`x ${token} x`) ? [index] : [],
    );
    assert.deepEqual(refusedTokens, [0]);
    assert.equal(
      lines.filter((one) => one.startsWith("[pod-check] probe.token ")).length,
      tokens.length,
    );
    const words = lines.filter((one) => one.startsWith("[pod-check] probe.word "));
    assert.equal(words.length, 9);
    assert.ok(words.some((one) => / result=fail word=curl-output /.test(one)));
    assert.ok(words.some((one) => / result=pass word=wget http_status=201 /.test(one)));
    assert.match(
      line(lines, "probe"),
      new RegExp(
        `result=fail accepted=\\d+ rejected=\\d+ undeleted=0 cause=item-content refused_items=${curl} refused_tokens=${refusedTokens.join(",")} refused_words=curl,curl-output,curl-url reason=`,
      ),
    );
    // No item, token or word is printed as text.
    assert.ok(!lines.some((one) => one.includes("--connect-timeout") || one.includes("curl -o")));
    assert.ok(salad.saladBodies.length <= 50);
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("probe: narrows a run of tokens when no token alone is refused", async () => {
    const { lines, salad } = await saladRun(
      ["--checks=probe"],
      refusing((command) => command.some((item) => item.includes('-o "$2"'))),
    );
    const command = commandOf(salad.saladBodies[0] ?? {}) ?? [];
    const curl = command.findIndex((item) => item.startsWith("curl -q "));
    const tokens = tokensOf(command[curl] ?? "");
    const at = tokens.indexOf("-o");
    assert.equal(lines.filter((one) => / probe.token result=fail /.test(one)).length, 0);
    assert.match(
      line(lines, "probe"),
      new RegExp(
        ` cause=item-content refused_items=${curl} refused_tokens=${at}-${at + 1} reason=`,
      ),
    );
    assert.ok(salad.saladBodies.length <= 50);
    // A trace that is not one is withheld.
    assert.match(line(lines, "probe.full"), / trace_id=withheld /);
  });

  test("probe: falls back on the prefixes when no download item is refused", async () => {
    const { lines, salad } = await saladRun(
      ["--checks=probe"],
      refusing((command) => command.some((item) => item.startsWith("log() {"))),
    );
    const command = commandOf(salad.saladBodies[0] ?? {}) ?? [];
    const index = command.findIndex((item) => item.startsWith("log() {"));
    assert.ok(index >= 0 && !probed(command).includes(index));
    assert.match(
      line(lines, "probe.item-alone"),
      new RegExp(`result=fail index=${index} length=${command[index]?.length} http_status=400 `),
    );
    assert.match(line(lines, "probe"), new RegExp(` cause=item-content refused_items=${index} `));
  });

  test("probe: bounds a total size Salad refuses", async () => {
    const { lines, salad } = await saladRun(
      ["--checks=probe"],
      refusing((command) => chars(command) > 3_050),
    );
    assert.ok(chars(commandOf(salad.saladBodies[0] ?? {}) ?? []) > 3_050);
    assert.match(
      line(lines, "probe.item-alone"),
      / result=pass index=\d+ length=\d+ http_status=201 /,
    );
    assert.match(
      line(lines, "probe.size.items"),
      / result=pass items=60 chars=67 http_status=201 /,
    );
    assert.match(
      line(lines, "probe.size.item"),
      / result=pass items=4 chars=1010 http_status=201 /,
    );
    assert.match(
      line(lines, "probe.size.total"),
      / result=fail items=8 chars=5000 http_status=400 /,
    );
    assert.equal(lines.filter((one) => one.includes("probe.character")).length, 0);
    assert.match(line(lines, "probe"), / cause=total-chars limit=3000-3100 reason=/);
    assertNothingLeaksOnSalad(lines, salad);
  });

  test("probe: names a command of many items Salad refuses", async () => {
    const { lines } = await saladRun(
      ["--checks=probe"],
      refusing((command) => command.length > 50),
    );
    assert.match(
      line(lines, "probe.size.items"),
      / result=fail items=60 chars=67 http_status=400 /,
    );
    assert.equal(lines.filter((one) => one.includes("probe.size.total")).length, 0);
    assert.match(
      line(lines, "probe"),
      / cause=item-count reason="Salad refused a command of 60 items."$/,
    );
  });

  test("probe: stops at Salad's first 429", async () => {
    const { code, lines, salad } = await saladRun(["--checks=probe"], {
      salad: {
        throttleAfter: 3,
        refuse: (body) => (commandOf(body)?.length ?? 0) > 3,
      },
    });
    assert.equal(code, 1);
    assert.equal(salad.saladBodies.length, 4);
    assert.match(line(lines, "probe.item"), / result=fail index=\d+ length=\d+ http_status=429 /);
    assert.match(
      line(lines, "probe"),
      / cause=throttled reason="Salad answered 429: the probe stopped."$/,
    );
  });

  test("probe runs on Salad only", async () => {
    assert.match(
      (parseInputs(["--checks=probe"], {}) as { problem: string }).problem,
      /The probe check runs on Salad only/,
    );
    assert.ok("inputs" in parseInputs(["--provider=salad", "--checks=ollama,probe"], {}));
    const lines: string[] = [];
    const runpod = new FakeRunpod(lines);
    const code = await podCheck({
      argv: ["--checks=probe"],
      env: { CODEMAN_RUNPOD_API_KEY: KEY, GITHUB_SHA: TEST_COMMIT },
      write: (one) => lines.push(one),
      git: () => "",
      fetch: runpod.fetch,
    });
    assert.equal(code, 2);
    assert.equal(runpod.bearers.length, 0);
  });

  test("--cleanup deletes every container group of the check, and no other", async () => {
    const lines: string[] = [];
    const salad = new FakeRunpod(lines);
    const group = (env: Record<string, string>) => {
      const pod = salad.addPod(env);
      pod.gpu = SALAD_CLASSES[1]?.name ?? "";
      pod.salad = { priority: "high", machines: ["machine-1"] };
      return pod;
    };
    const ours = group({ CODEMAN_ORGANIZATION: OWNER, CODEMAN_POOL: `${OWNER}-9-1` });
    const theirs = group({ CODEMAN_ORGANIZATION: "acme" });
    const code = await podCheck({
      argv: ["--cleanup", "--provider=salad"],
      env: SALAD_ENV,
      write: (one) => lines.push(one),
      git: () => "",
      fetch: salad.fetch,
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(ours.status, "TERMINATED");
    assert.equal(theirs.status, "RUNNING");
    assert.deepEqual(lines, ["[pod-check] cleanup result=pass pods=1"]);
  });
});

describe("parseInputs", () => {
  test("takes arguments over the environment, and defaults", () => {
    const parsed = parseInputs(["--checks=vllm,blocked"], {
      CODEMAN_POD_CHECK_CHECKS: "ollama",
      CODEMAN_POD_CHECK_GPU: "NVIDIA L4",
      CODEMAN_POD_CHECK_MAX_MINUTES: "",
    });
    assert.deepEqual(parsed, {
      inputs: {
        provider: "runpod",
        gpu: "NVIDIA L4",
        community: true,
        checks: ["vllm", "blocked"],
        ollamaModel: "qwen2.5:0.5b",
        vllmModel: "Qwen/Qwen2.5-0.5B-Instruct",
        maxMinutes: 60,
        maxUsd: 2,
        generateKinds: ["image"],
        generateEngine: "vllm",
        generateSettings: "cheap",
        vllmSwap: "sleep",
        cleanup: false,
      },
    });
  });

  test("takes the generate check's kinds, engine, settings and vLLM's swap, on either provider", () => {
    const parsed = parseInputs(
      ["--checks=generate", "--generate-kinds=video,3d", "--generate-settings=default"],
      {
        CODEMAN_POD_CHECK_VLLM_SWAP: "restart",
        CODEMAN_POD_CHECK_GENERATE_ENGINE: "ollama",
      },
    );
    assert.ok("inputs" in parsed);
    assert.deepEqual(
      [
        parsed.inputs.checks,
        parsed.inputs.generateKinds,
        parsed.inputs.generateEngine,
        parsed.inputs.generateSettings,
        parsed.inputs.vllmSwap,
      ],
      [["generate"], ["video", "3d"], "ollama", "default", "restart"],
    );
    const salad = parseInputs(["--provider=salad", "--checks=generate"], {});
    assert.ok("inputs" in salad, JSON.stringify(salad));
    // An explicit GPU type, the 32 and 96 GB ones included, on either provider (decision 30).
    for (const provider of ["runpod", "salad"]) {
      for (const gpu of [
        "NVIDIA GeForce RTX 5090",
        "NVIDIA RTX PRO 6000 Blackwell Server Edition",
        "NVIDIA RTX PRO 6000 Blackwell Workstation Edition",
      ]) {
        const parsed = parseInputs([`--provider=${provider}`, `--gpu=${gpu}`], {});
        assert.ok("inputs" in parsed && parsed.inputs.gpu === gpu, `${provider} ${gpu}`);
      }
    }
    assert.ok("problem" in parseInputs(["--provider=salad", "--gpu=RTX 5090 (32 GB)"], {}));
  });

  test("takes up to 60 minutes on Runpod and 120 on Salad, the most by default", () => {
    const minutes = (argv: string[]) => {
      const parsed = parseInputs(argv, {});
      return "inputs" in parsed ? parsed.inputs.maxMinutes : parsed.problem;
    };
    assert.equal(minutes([]), 60);
    assert.equal(minutes(["--provider=salad"]), 120);
    assert.equal(minutes(["--provider=salad", "--max-minutes=90"]), 90);
    assert.equal(minutes(["--provider=salad", "--max-minutes=15"]), 15);
    assert.equal(
      minutes(["--max-minutes=61"]),
      "The max minutes must be a whole number from 15 to 60 on Runpod.",
    );
    assert.equal(
      minutes(["--provider=salad", "--max-minutes=121"]),
      "The max minutes must be a whole number from 15 to 120 on Salad.",
    );
    assert.match(String(minutes(["--provider=salad", "--max-minutes=14"])), /from 15 to 120/);
  });

  test("refuses what its patterns do not match", () => {
    for (const argv of [
      ["--gpu=NVIDIA H100 80GB HBM3"],
      ["--checks=ollama,ollama"],
      ["--community=yes"],
      ["--checks=all"],
      ["--ollama-model=Qwen2.5;rm"],
      ["--vllm-model=../etc/passwd"],
      ["--max-minutes=90"],
      ["--max-minutes=1e2"],
      ["--max-usd=0"],
      ["--max-usd=5.01"],
      ["--max-usd=10"],
      ["--max-usd=2,5"],
      ["--max-usd=1e0"],
      ["--max-usd=-1"],
      ["--unknown=1"],
      ["--gpu=NVIDIA L4", "--gpu=NVIDIA L4"],
      ["--generate-kinds=image,image"],
      ["--generate-kinds=text"],
      ["--vllm-swap=sleep-level-2"],
      ["--generate-engine=llama.cpp"],
      ["--generate-engine=VLLM"],
      ["--generate-settings=max"],
      ["--generate-settings=cheap,default"],
      ["--logs-dir=../pod-logs"],
      ["--logs-dir=/tmp/a/../b"],
      ["--logs-dir=/tmp/pod logs"],
      ["--logs-dir=/tmp/$HOME"],
    ]) {
      assert.ok("problem" in parseInputs(argv, {}), argv.join(" "));
    }
  });

  test("takes the logs directory from its argument or its variable, and none by default", () => {
    const parsed = (argv: string[], env: Record<string, string> = {}) => {
      const result = parseInputs(argv, env);
      assert.ok("inputs" in result);
      return result.inputs.logsDir;
    };
    assert.equal(parsed([]), undefined);
    assert.equal(
      parsed([], { CODEMAN_POD_CHECK_LOGS_DIR: "/home/runner/work/_temp/pod-logs" }),
      "/home/runner/work/_temp/pod-logs",
    );
    assert.equal(parsed(["--logs-dir=pod-logs"], { CODEMAN_POD_CHECK_LOGS_DIR: "x" }), "pod-logs");
  });
});

describe("runCommit", () => {
  test("takes GITHUB_SHA, else git's HEAD, and only a full SHA", () => {
    const head = "f".repeat(40);
    assert.equal(
      runCommit({ GITHUB_SHA: TEST_COMMIT }, () => head),
      TEST_COMMIT,
    );
    assert.equal(
      runCommit({}, () => `${head}\n`),
      head,
    );
    assert.equal(
      runCommit({}, () => "main"),
      undefined,
    );
    assert.equal(
      runCommit({}, () => {
        throw new Error("not a repository");
      }),
      undefined,
    );
  });
});

describe("NodeWatch", () => {
  const T = Date.parse("2026-11-24T12:00:00Z");
  const on = (machine: string, state: string, since?: number) => ({ machine, state, since });

  test("bills from when the instance started running to when it stopped", () => {
    const watch = new NodeWatch();
    watch.record("g", [on("m1", "downloading", T)], T + 1_000);
    assert.equal(watch.billed("g"), undefined);
    watch.record("g", [on("m1", "running", T + 60_000)], T + 90_000);
    assert.deepEqual(watch.billed("g"), { from: T + 60_000, to: undefined });
    watch.record("g", [on("m1", "running", T + 60_000)], T + 200_000);
    watch.record("g", [on("m1", "stopping", T + 250_000)], T + 260_000);
    assert.deepEqual(watch.billed("g"), { from: T + 60_000, to: T + 250_000 });
  });

  test("ends the run at the read that lists no instance, without a stopping time", () => {
    const watch = new NodeWatch();
    watch.record("g", [on("m1", "running", T)], T + 10_000);
    watch.record("g", [], T + 50_000);
    assert.deepEqual(watch.billed("g"), { from: T, to: T + 50_000 });
  });

  test("knows no billed time when the pod moved, ran again, or gave no time", () => {
    const moved = new NodeWatch();
    moved.record("g", [on("m1", "running", T)], T);
    moved.record("g", [on("m2", "running", T + 5_000)], T + 6_000);
    assert.equal(moved.moved("g"), true);
    assert.equal(moved.billed("g"), undefined);

    const again = new NodeWatch();
    again.record("g", [on("m1", "running", T)], T);
    again.record("g", [], T + 1_000);
    again.record("g", [on("m1", "running", T + 2_000)], T + 3_000);
    assert.equal(again.billed("g"), undefined);

    const untimed = new NodeWatch();
    untimed.record("g", [on("m1", "running")], T);
    assert.equal(untimed.billed("g"), undefined);
  });

  test("a machine the instance only downloaded on, as one Codeman moved it from, is no move", () => {
    const watch = new NodeWatch();
    watch.record("g", [on("m1", "downloading", T)], T + 1_000);
    watch.record("g", [on("m2", "allocating", T + 300_000)], T + 301_000);
    watch.record("g", [on("m2", "creating", T + 400_000)], T + 401_000);
    watch.record("g", [on("m2", "running", T + 500_000)], T + 501_000);
    assert.equal(watch.moved("g"), false);
    assert.deepEqual(watch.billed("g"), { from: T + 500_000, to: undefined });
  });
});
