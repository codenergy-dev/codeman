import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  cudaRefusal,
  findCommand,
  hostMemoryText,
  listenEverywhere,
  memoryLimit,
  memoryRoom,
  oomKills,
  providerTermination,
} from "./host.ts";

test("a pod that Runpod gave its ID and key asks Runpod to terminate it", async () => {
  const terminated: string[] = [];
  const keys: string[] = [];
  const terminate = providerTermination(
    { RUNPOD_POD_ID: "abc", RUNPOD_API_KEY: "pod-key" },
    (key) => {
      keys.push(key);
      return { pods: { terminate: async (id: string) => void terminated.push(id) } } as never;
    },
  );
  await terminate?.();
  assert.deepEqual(terminated, ["abc"]);
  assert.deepEqual(keys, ["pod-key"]);
});

test("a pod given no key by its provider has no way but to exit", () => {
  assert.equal(providerTermination({}), undefined);
  assert.equal(providerTermination({ RUNPOD_POD_ID: "abc" }), undefined);
});

test("the gateway listens on IPv6 and IPv4, or on IPv4 alone without IPv6", async () => {
  const hosts: string[] = [];
  assert.equal(await listenEverywhere(async (host) => hosts.push(host)), 1);
  assert.deepEqual(hosts, ["::"]);
  const fallback: string[] = [];
  await listenEverywhere(async (host) => {
    fallback.push(host);
    if (host === "::") throw Object.assign(new Error("no IPv6"), { code: "EAFNOSUPPORT" });
  });
  assert.deepEqual(fallback, ["::", "0.0.0.0"]);
  await assert.rejects(
    listenEverywhere(async () => {
      throw Object.assign(new Error("in use"), { code: "EADDRINUSE" });
    }),
    /in use/,
  );
});

test("the gateway finds its engine's command on the image's PATH, executable only", async () => {
  const root = await mkdtemp(join(tmpdir(), "codeman-host-"));
  try {
    const [empty, bin] = [join(root, "empty"), join(root, "bin")];
    await Promise.all([mkdir(empty), mkdir(bin)]);
    await writeFile(join(bin, "ollama"), "#!/bin/sh\n");
    await chmod(join(bin, "ollama"), 0o755);
    await writeFile(join(bin, "vllm"), "not executable");
    const env = { PATH: `${empty}::${bin}` };
    assert.equal(await findCommand("ollama", env), join(bin, "ollama"));
    assert.equal(await findCommand("vllm", env), undefined, "not executable");
    assert.equal(await findCommand("ollama", {}), undefined, "no PATH");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const GIB = 2 ** 30;

/** A reader of the files given, by path; any other path fails, as a missing file. */
function files(contents: Record<string, string>) {
  return async (path: string) => {
    const text = contents[path];
    if (text === undefined) throw new Error(`ENOENT: ${path}`);
    return text;
  };
}

const MEMINFO = `MemTotal:       65536000 kB\nMemFree:         1000000 kB\nMemAvailable:   ${50 * 1024 * 1024} kB\n`;

test("the pod's memory room is the lesser of MemAvailable and its cgroup v2's room", async () => {
  // 40 GiB limit, 30 GiB in use of which 8 GiB is inactive file cache: 18 GiB of room.
  const limited = await memoryRoom(
    files({
      "/proc/meminfo": MEMINFO,
      "/sys/fs/cgroup/memory.max": `${40 * GIB}\n`,
      "/sys/fs/cgroup/memory.current": `${30 * GIB}\n`,
      "/sys/fs/cgroup/memory.stat": `anon 1\ninactive_file ${8 * GIB}\nactive_file 2\n`,
    }),
  );
  assert.deepEqual(limited, { bytes: 18 * GIB, available: 50 * GIB, cgroup: 18 * GIB });
  // An unlimited cgroup leaves MemAvailable.
  const unlimited = await memoryRoom(
    files({
      "/proc/meminfo": MEMINFO,
      "/sys/fs/cgroup/memory.max": "max\n",
      "/sys/fs/cgroup/memory.current": `${30 * GIB}\n`,
    }),
  );
  assert.deepEqual(unlimited, { bytes: 50 * GIB, available: 50 * GIB, cgroup: undefined });
});

test("the pod's memory room reads cgroup v1, unlimited or not, and nothing when it cannot read", async () => {
  const v1 = (limit: number | string) =>
    memoryRoom(
      files({
        "/proc/meminfo": MEMINFO,
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": `${limit}\n`,
        "/sys/fs/cgroup/memory/memory.usage_in_bytes": `${20 * GIB}\n`,
        "/sys/fs/cgroup/memory/memory.stat": `cache 9\ntotal_inactive_file ${4 * GIB}\n`,
      }),
    );
  assert.deepEqual(await v1(32 * GIB), { bytes: 16 * GIB, available: 50 * GIB, cgroup: 16 * GIB });
  // The kernel's no limit, a page count's maximum.
  assert.equal((await v1("9223372036854771712"))?.bytes, 50 * GIB);
  assert.equal(await memoryRoom(files({})), undefined);
});

test("a host's CUDA is refused when older than needed, naming both versions", () => {
  assert.equal(cudaRefusal("13.0", "13.0", "x"), undefined);
  assert.equal(cudaRefusal("13.2", "13.0", "x"), undefined);
  assert.match(
    cudaRefusal("12.10", "13.0", "x")?.message ?? "",
    /CUDA 12\.10, older than the 13\.0 that x needs/,
  );
  assert.equal(cudaRefusal("12.10", "12.2", "x"), undefined, "12.10 is above 12.2");
});

test("the OOM kills of the pod's cgroup, from cgroup v2, else v1, else unknown", async () => {
  const v2 = "low 0\nhigh 0\nmax 12\noom 3\noom_kill 2\noom_group_kill 0\n";
  assert.equal(await oomKills(files({ "/sys/fs/cgroup/memory.events": v2 })), 2);
  const v1 = "oom_kill_disable 0\nunder_oom 0\noom_kill 5\n";
  assert.equal(await oomKills(files({ "/sys/fs/cgroup/memory/memory.oom_control": v1 })), 5);
  assert.equal(await oomKills(files({})), undefined);
  // A kernel older than the counter writes no `oom_kill` line.
  assert.equal(
    await oomKills(
      files({ "/sys/fs/cgroup/memory/memory.oom_control": "oom_kill_disable 0\nunder_oom 0\n" }),
    ),
    undefined,
  );
});

test("the pod's memory limit: its cgroup's, else the host's total", async () => {
  const gib = 2 ** 30;
  assert.equal(
    await memoryLimit(files({ "/sys/fs/cgroup/memory.max": `${46 * gib}\n` })),
    46 * gib,
  );
  const meminfo = "MemTotal:       65536000 kB\nMemAvailable:   1000 kB\n";
  assert.equal(
    await memoryLimit(files({ "/sys/fs/cgroup/memory.max": "max\n", "/proc/meminfo": meminfo })),
    65_536_000 * 1024,
  );
  assert.equal(
    await memoryLimit(
      files({
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": `${32 * gib}`,
        "/proc/meminfo": meminfo,
      }),
    ),
    32 * gib,
  );
  // cgroup v1's "no limit" is a huge number.
  assert.equal(
    await memoryLimit(
      files({
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712",
        "/proc/meminfo": meminfo,
      }),
    ),
    65_536_000 * 1024,
  );
  assert.equal(await memoryLimit(files({})), undefined);
});

test("a generator the host's memory killed names the limit, and blames the host", () => {
  assert.equal(
    hostMemoryText("Wan-AI/Wan2.2-TI2V-5B-Diffusers", 31.5 * 2 ** 30),
    "The host ran out of memory (its limit: 31.5 GiB) while Wan-AI/Wan2.2-TI2V-5B-Diffusers loaded or ran: a fault of this host, so another attempt may land on a host with more memory.",
  );
  assert.match(hostMemoryText("x", undefined), /\(its limit unknown\) while x loaded or ran/);
});
