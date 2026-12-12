import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  cudaRefusal,
  driverLine,
  driverText,
  driverVersions,
  findCommand,
  gpuRefusal,
  HostGpuUnusable,
  hostFaultCode,
  hostGpu,
  hostMemoryText,
  listenEverywhere,
  memoryLimit,
  memoryRoom,
  oomKills,
  providerTermination,
  readOnce,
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

/** `nvidia-smi`'s output on a Runpod RTX 4090, cut to its header and first GPU. */
const NVIDIA_SMI = `Thu Dec 11 21:02:13 2026
+-----------------------------------------------------------------------------------------+
| NVIDIA-SMI 550.127.05             Driver Version: 550.127.05     CUDA Version: 12.4     |
|-----------------------------------------+------------------------+----------------------+
| GPU  Name                 Persistence-M | Bus-Id          Disp.A | Volatile Uncorr. ECC |
| Fan  Temp   Perf          Pwr:Usage/Cap |           Memory-Usage | GPU-Util  Compute M. |
|                                         |                        |               MIG M. |
|=========================================+========================+======================|
|   0  NVIDIA GeForce RTX 4090        On  |   00000000:81:00.0 Off |                  Off |
|  0%   31C    P8             21W /  450W |       2MiB /  24564MiB |      0%      Default |
+-----------------------------------------+------------------------+----------------------+
`;

test("what nvidia-smi says of the host's GPU: its name, driver, CUDA and memory, or its error", async () => {
  assert.deepEqual(
    await hostGpu(
      async () => NVIDIA_SMI,
      async () => 24564,
    ),
    {
      totalBytes: 24564 * 2 ** 20,
      said: "nvidia-smi: NVIDIA GeForce RTX 4090, driver 550.127.05, CUDA 12.4, 24564 MiB",
    },
  );
  const failed = await hostGpu(
    async () => {
      throw new Error(
        `Command failed: nvidia-smi\nFailed to initialize NVML: Unknown Error\n${"x".repeat(200)}`,
      );
    },
    async () => undefined,
  );
  assert.equal(failed.totalBytes, undefined);
  assert.match(
    failed.said,
    /^nvidia-smi failed: Command failed: nvidia-smi Failed to initialize NVML: Unknown Error x+…$/,
  );
  assert.equal(failed.said.length, "nvidia-smi failed: ".length + 120);
  assert.deepEqual(
    await hostGpu(
      async () => "No devices were found",
      async () => {
        throw new Error("no nvidia-smi");
      },
    ),
    { totalBytes: undefined, said: "nvidia-smi said: No devices were found" },
  );
});

test("the gateway's line on the driver gives its versions, or says which nvidia-smi did not give", () => {
  const both = driverVersions(NVIDIA_SMI);
  assert.deepEqual(both, { driver: "550.127.05", cuda: "12.4" });
  assert.equal(driverLine(both), "The host's driver is 550.127.05, for CUDA 12.4.");
  assert.equal(driverText(both), "driver 550.127.05, CUDA 12.4");
  // As on a Salad host, under WSL2.
  const noCuda = driverVersions("| NVIDIA-SMI 580.102.01   Driver Version: 581.57   |");
  assert.deepEqual(noCuda, { driver: "581.57", cuda: undefined });
  assert.equal(driverLine(noCuda), "The host's driver is 581.57; nvidia-smi gave no CUDA version.");
  assert.equal(driverText(noCuda), "driver 581.57, no CUDA version");
  const none = driverVersions("No devices were found");
  assert.equal(
    driverLine(none),
    "nvidia-smi gave neither the driver's version nor its CUDA version.",
  );
  assert.equal(driverText(none), "no driver version, no CUDA version");
});

test("nvidia-smi is read once for every reader, its error too", async () => {
  let reads = 0;
  const read = readOnce(async () => {
    reads++;
    throw new Error("spawn nvidia-smi ENOENT");
  });
  await assert.rejects(read(), /ENOENT/);
  await assert.rejects(read(), /ENOENT/);
  assert.equal(reads, 1);
});

test("a GPU Ollama cannot use is the host's fault, with its own marker", () => {
  const refusal = gpuRefusal("qwen2.5:0.5b", 0.9e9, 24564 * 2 ** 20, "nvidia-smi: RTX 4090");
  assert.ok(refusal instanceof HostGpuUnusable);
  assert.equal(
    refusal.message,
    "Ollama found no GPU it could use on this host and loaded `qwen2.5:0.5b` (0.9 GB) in the host's memory instead, though the GPU has 25.8 GB (nvidia-smi: RTX 4090): a fault of this host, not of the settings, so another attempt may land on a working host.",
  );
  assert.equal(hostFaultCode(refusal), "host-gpu");
  assert.equal(hostFaultCode(cudaRefusal("12.8", "13.0", "x")), "host-cuda");
  assert.equal(hostFaultCode(new Error("the model does not fit")), undefined);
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
