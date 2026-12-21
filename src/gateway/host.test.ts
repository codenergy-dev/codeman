import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  cudaFailed,
  cudaFromDriverVersion,
  cudaRefusal,
  driverLine,
  driverText,
  driverVersions,
  findCommand,
  gpuCheckContext,
  gpuRefusal,
  HostGpuUnusable,
  hostFaultCode,
  hostGpu,
  hostMemoryBlame,
  hostMemoryRefusal,
  hostMemoryText,
  hostMemoryUsed,
  libcudaText,
  listenEverywhere,
  mappedLibcuda,
  memoryLimit,
  memoryRoom,
  nvidiaSmiSaid,
  oomKills,
  type ProcFiles,
  providerTermination,
  readOnce,
  roomText,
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
      "/sys/fs/cgroup/memory.stat": `anon 1\ninactive_file ${8 * GIB}\nactive_file ${3 * GIB}\n`,
    }),
  );
  // The files' cache, active or not, is the pod's to take back.
  assert.deepEqual(limited, { bytes: 21 * GIB, available: 50 * GIB, cgroup: 21 * GIB });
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
        "/sys/fs/cgroup/memory/memory.stat": `cache 9\nactive_file 5\ntotal_inactive_file ${4 * GIB}\ntotal_active_file ${2 * GIB}\n`,
      }),
    );
  assert.deepEqual(await v1(32 * GIB), { bytes: 18 * GIB, available: 50 * GIB, cgroup: 18 * GIB });
  // The kernel's no limit, a page count's maximum.
  assert.equal((await v1("9223372036854771712"))?.bytes, 50 * GIB);
  assert.equal(await memoryRoom(files({})), undefined);
});

test("the host's memory the pod uses is its anonymous and shared memory, not the files' cache", async () => {
  const v2 = { "/sys/fs/cgroup/memory.stat": `anon 3000\nfile 90000\nshmem 500\nfile_mapped 7\n` };
  const v1 = {
    "/sys/fs/cgroup/memory/memory.stat": `cache 90000\nrss 1\nshmem 2\ntotal_cache 90000\ntotal_rss 4000\ntotal_shmem 600\n`,
  };
  assert.equal(await hostMemoryUsed(files(v2)), 3500);
  assert.equal(await hostMemoryUsed(files(v1)), 4600);
  assert.equal(await hostMemoryUsed(files({ ...v1, ...v2 })), 3500, "v2 first");
  // Nothing rather than a part of it, and nothing when neither can be read.
  assert.equal(
    await hostMemoryUsed(files({ "/sys/fs/cgroup/memory.stat": "anon 3000\n" })),
    undefined,
  );
  assert.equal(await hostMemoryUsed(files({})), undefined);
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
  // WSL2's header on a Salad RTX 5090: the Windows driver's KMD version and the CUDA UMD one.
  const wsl = driverVersions(
    "| NVIDIA-SMI 620.73.04              KMD Version: 621.40         CUDA UMD Version: 13.5     |",
  );
  assert.deepEqual(wsl, { driver: "621.40", cuda: "13.5" });
  assert.equal(driverLine(wsl), "The host's driver is 621.40, for CUDA 13.5.");
  const none = driverVersions("No devices were found");
  assert.equal(
    driverLine(none),
    "nvidia-smi gave neither the driver's version nor its CUDA version.",
  );
  assert.equal(driverText(none), "no driver version, no CUDA version");
});

test("the driver's line adds what libcuda says, which wins over nvidia-smi when they differ", () => {
  const wsl = "/usr/lib/wsl/lib/libcuda.so.1";
  const both = driverVersions(
    "| NVIDIA-SMI 580.102.01   Driver Version: 581.57   CUDA Version: 13.0 |",
  );
  assert.equal(
    driverLine(both, { version: "13.0", paths: [wsl] }),
    "The host's driver is 581.57, for CUDA 13.0; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1).",
  );
  // As on a Salad host under WSL2, on 2026-12-14.
  assert.equal(
    driverLine(driverVersions("No version here"), { version: "13.0", paths: [wsl] }),
    "nvidia-smi gave neither the driver's version nor its CUDA version; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1).",
  );
  assert.equal(
    driverLine(driverVersions(NVIDIA_SMI), {
      version: "13.0",
      paths: ["/usr/local/cuda/compat/libcuda.so.580.82.07"],
    }),
    "The host's driver is 550.127.05, for CUDA 12.4; libcuda says CUDA 13.0 (/usr/local/cuda/compat/libcuda.so.580.82.07), which the generators' version check takes.",
  );
  assert.equal(
    driverLine(both, {
      version: "13.0",
      paths: [wsl],
      error: "cuInit did not return: the probe exited with SIGSEGV",
    }),
    "The host's driver is 581.57, for CUDA 13.0; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1), but cuInit did not return: the probe exited with SIGSEGV.",
  );
  assert.equal(
    driverLine(both, { paths: [], error: "libcuda.so.1 could not be loaded: not found" }),
    "The host's driver is 581.57, for CUDA 13.0; libcuda gave no CUDA version: libcuda.so.1 could not be loaded: not found.",
  );
  assert.equal(libcudaText({ version: "13.0", paths: [wsl] }), "libcuda: CUDA 13.0");
  assert.equal(libcudaText({ paths: [], error: "x" }), "libcuda: no CUDA version");
  assert.equal(libcudaText(undefined), "libcuda unread");
  assert.deepEqual([13000, 12080, 13020, 0, Number.NaN].map(cudaFromDriverVersion), [
    "13.0",
    "12.8",
    "13.2",
    undefined,
    undefined,
  ]);
});

/** A `/proc` of the given processes: each its parent, its name and its mapped files. */
function fakeProc(processes: Record<number, { parent: number; comm: string; maps: string[] }>): {
  proc: ProcFiles;
  read: string[];
} {
  const read: string[] = [];
  return {
    read,
    proc: {
      entries: async () => ["self", "cpuinfo", ...Object.keys(processes)],
      read: async (path) => {
        read.push(path);
        const [, pid, file] = /^\/proc\/(\d+)\/(\w+)$/.exec(path) ?? [];
        const one = processes[Number(pid)];
        if (!one) throw new Error("ENOENT");
        if (file === "stat") return `${pid} (${one.comm}) S ${one.parent} ${pid} ${pid} 0 -1\n`;
        return one.maps
          .map(
            (file, index) =>
              `7f00000${index}000-7f00000${index}fff r-xp 00000000 08:01 12345   ${file}`,
          )
          .concat("7ffd0000-7ffd1000 rw-p 00000000 00:00 0                          [stack]")
          .join("\n");
      },
    },
  };
}

test("a failed GPU check logs the libcuda the engine's processes mapped, and what nvidia-smi printed", async () => {
  const wsl = "/usr/lib/wsl/lib/libcuda.so.1";
  const { proc } = fakeProc({
    1: { parent: 0, comm: "bootstrap", maps: ["/usr/bin/bash"] },
    100: { parent: 1, comm: "vllm", maps: ["/usr/bin/python3.12"] },
    // vLLM's engine process, a child of its server, and its own child.
    120: {
      parent: 100,
      comm: "VLLM::EngineCore (x)",
      maps: [wsl, "/usr/lib/wsl/drivers/nv.inf_amd64/libcuda.so.1.1", "/usr/lib/libcudart.so.13"],
    },
    130: { parent: 120, comm: "python3", maps: [wsl] },
    // Not the engine's: its libcuda is left out.
    200: { parent: 1, comm: "python3", maps: ["/other/libcuda.so.1"] },
  });
  assert.deepEqual(await mappedLibcuda(100, proc), [
    wsl,
    "/usr/lib/wsl/drivers/nv.inf_amd64/libcuda.so.1.1",
  ]);
  assert.deepEqual(await mappedLibcuda(undefined, proc), []);
  assert.deepEqual(
    await mappedLibcuda(100, {
      entries: async () => Promise.reject(new Error("EACCES")),
      read: async () => Promise.reject(new Error("EACCES")),
    }),
    [],
  );
  assert.deepEqual(await gpuCheckContext({ enginePid: 100, smi: async () => NVIDIA_SMI, proc }), [
    "the engine's processes mapped /usr/lib/wsl/lib/libcuda.so.1, /usr/lib/wsl/drivers/nv.inf_amd64/libcuda.so.1.1.",
    "nvidia-smi printed: Thu Dec 11 21:02:13 2026 / NVIDIA-SMI 550.127.05 Driver Version: 550.127.05 CUDA Version: 12.4 / GPU Name Persistence-M | Bus-Id Disp.A | Volatile Uncorr. ECC / Fan Temp Perf Pwr:Usage/Cap | Memory-Usage | GPU-Util Compute M. / MIG M. / 0 NVIDIA GeForce RTX 4090 On | 00000000:81:00.0 Off | Off.",
  ]);
  // An Ollama pod's engine may map none; nvidia-smi may fail.
  assert.deepEqual(
    await gpuCheckContext({
      enginePid: 200,
      smi: async () =>
        Promise.reject(new Error("Command failed: nvidia-smi\nNVIDIA-SMI has failed")),
      proc: fakeProc({ 200: { parent: 1, comm: "ollama", maps: [] } }).proc,
    }),
    [
      "no engine process mapped libcuda.",
      "nvidia-smi failed: Command failed: nvidia-smi NVIDIA-SMI has failed.",
    ],
  );
  assert.equal(nvidiaSmiSaid({ text: "\n" }), "nvidia-smi printed nothing");
  assert.equal(
    nvidiaSmiSaid({ text: "x".repeat(1000) }).length,
    "nvidia-smi printed: ".length + 400,
  );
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

test("a job's CUDA error is told from a lack of GPU memory and from the others", () => {
  for (const error of [
    "AcceleratorError: CUDA error: unspecified launch failure\nSearch for `cudaErrorLaunchFailure'",
    "RuntimeError: CUDA error: device-side assert triggered",
    "RuntimeError: CUDA unknown error - this may be due to an incorrectly set up environment",
  ]) {
    assert.equal(cudaFailed(error), true, error);
  }
  for (const error of [
    "OutOfMemoryError: CUDA out of memory. Tried to allocate 2.60 GiB.",
    "RuntimeError: CUDA out of memory.",
    "AcceleratorError: CUDA error: out of memory",
    "RuntimeError: CUDA error: out of memory",
    "ValueError: the input image cannot be read: truncated",
  ]) {
    assert.equal(cudaFailed(error), false, error);
  }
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

test("a generator the host's memory killed blames Codeman's estimate at or above the ask, else the host", () => {
  const what = "Wan-AI/Wan2.2-TI2V-5B-Diffusers";
  assert.deepEqual(hostMemoryBlame(what, 46.57 * 2 ** 30, 37), {
    text: "The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while Wan-AI/Wan2.2-TI2V-5B-Diffusers loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.",
    code: "memory-estimate",
  });
  assert.match(hostMemoryBlame(what, 37e9, 37).text, /at its limit of 34\.5 GiB, at the 37 GB/);
  // Below the ask, or with the limit or the ask unknown: the host, as before.
  for (const [limit, asked] of [
    [37e9 - 1, 37],
    [undefined, 37],
    [31.5 * 2 ** 30, undefined],
  ] as const) {
    assert.deepEqual(hostMemoryBlame(what, limit, asked), {
      text: hostMemoryText(what, limit),
      code: "host-memory",
    });
  }
});

test("a job the host's memory has no room for blames the host, or Codeman's estimate, with the figures", () => {
  const refusal = (limit: number | undefined, asked: number | undefined) =>
    hostMemoryRefusal("org/video", "it needs 27.0 GiB", limit, asked);
  for (const [limit, asked, shown] of [
    [30 * GIB, 43, "its limit: 30.0 GiB"],
    [30 * GIB, undefined, "its limit: 30.0 GiB"],
    [undefined, 43, "its limit unknown"],
  ] as const) {
    assert.deepEqual(refusal(limit, asked), {
      text: `The host ran out of memory (${shown}) before org/video loaded: it needs 27.0 GiB. A fault of this host, so another attempt may land on a host with more memory.`,
      code: "host-memory",
    });
  }
  assert.deepEqual(refusal(50 * GIB, 43), {
    text: "The host ran out of memory at its limit of 50.0 GiB, above the 43 GB Codeman asked for, before org/video loaded: it needs 27.0 GiB. Codeman's estimate of the host memory falls short, not a fault of this host, so another attempt would likely fail again.",
    code: "memory-estimate",
  });
  assert.match(refusal(43e9, 43).text, /at its limit of 40\.0 GiB, at the 43 GB/);
});

test("a memory room's text gives each bound that was read", () => {
  assert.equal(
    roomText({ bytes: 18 * GIB, available: 50 * GIB, cgroup: 18 * GIB }),
    "the pod may use 18.0 GiB more (MemAvailable 50.0 GiB, the cgroup's room 18.0 GiB)",
  );
  assert.equal(
    roomText({ bytes: 50 * GIB, available: 50 * GIB }),
    "the pod may use 50.0 GiB more (MemAvailable 50.0 GiB)",
  );
});
