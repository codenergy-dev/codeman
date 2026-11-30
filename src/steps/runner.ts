import { spawnSync } from "node:child_process";
import { AGENT_USER, program, REQUIRED_PROGRAMS, TRUSTED_DIRS } from "../sandbox.ts";
import type { Services } from "../services.ts";

/**
 * `check-runner`: the agent job's first Codeman step, before the repository's setup action and
 * any download. It checks that the runner can hold the agent's jail (src/sandbox.ts), and fails
 * at once, naming each prerequisite it lacks, rather than after the run opened its key. The
 * runner is the `runner` input of a node, in Codeman's stage.yml, which may be another than GitHub's
 * ubuntu-26.04.
 */

/** What the check reads of the runner, so tests can give a fake one. */
export interface RunnerProbe {
  platform: NodeJS.Platform;
  /** The program's trusted path; throws, saying why, when the runner has none. */
  program(name: string): string;
  /** Runs `argv` and returns its exit status, with its error output. */
  run(argv: readonly string[]): { status: number | null; stderr: string };
}

/** Each prerequisite of the jail this runner lacks, as a sentence; none when it holds them all. */
export function jailProblems(probe: RunnerProbe): string[] {
  if (probe.platform !== "linux") {
    return [`The agent's jail needs a Linux runner, but this one is ${probe.platform}.`];
  }
  const problems: string[] = [];
  const missing: string[] = [];
  for (const name of REQUIRED_PROGRAMS) {
    try {
      probe.program(name);
    } catch {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    problems.push(
      `These programs are missing, or are not owned by root and writable only by it, in ${TRUSTED_DIRS.join(", ")}: ${missing.join(", ")}.`,
    );
  }
  if (missing.includes("sudo")) return problems;
  const sudo = probe.program("sudo");
  const asRoot = (name: string, args: readonly string[]) =>
    probe.run([sudo, "-n", "--", probe.program(name), ...args]);
  const why = (result: { stderr: string }) => {
    const text = result.stderr.trim().split("\n")[0] ?? "";
    return text ? ` (${text.slice(0, 200)})` : "";
  };
  const root = probe.run([sudo, "-n", "true"]);
  if (root.status !== 0) {
    problems.push(
      `The runner's user cannot run sudo without a password${why(root)}: Codeman creates the agent's user and its jail as root.`,
    );
    return problems;
  }
  if (!missing.includes("useradd")) {
    const useradd = asRoot("useradd", ["--help"]);
    if (useradd.status !== 0) {
      problems.push(
        `sudo does not let the runner's user run useradd${why(useradd)}: Codeman creates the user ${AGENT_USER}.`,
      );
    }
  }
  if (!missing.includes("unshare") && !missing.includes("mount") && !missing.includes("bash")) {
    const jail = asRoot("unshare", [
      "--mount",
      "--pid",
      "--ipc",
      "--fork",
      "--propagation",
      "private",
      "--",
      probe.program("bash"),
      "-c",
      `${probe.program("mount")} -n -t tmpfs -o mode=1777,nosuid,nodev tmpfs /tmp`,
    ]);
    if (jail.status !== 0) {
      problems.push(
        `The runner cannot create mount, PID and IPC namespaces as root and mount in them${why(jail)}, as the agent's jail does. A container runner needs SYS_ADMIN, and seccomp and AppArmor that allow it.`,
      );
    }
  }
  return problems;
}

/** The real runner. */
export const realRunner: RunnerProbe = {
  platform: process.platform,
  program,
  run(argv) {
    const [command = "", ...args] = argv;
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30_000 });
    return { status: result.status, stderr: result.stderr ?? "" };
  },
};

export async function checkRunner(
  services: Services,
  probe: RunnerProbe = realRunner,
): Promise<void> {
  const problems = jailProblems(probe);
  if (problems.length > 0) {
    throw new Error(
      `This runner cannot hold the agent's jail (docs/runs/agent.md#what-the-runner-needs):\n- ${problems.join("\n- ")}`,
    );
  }
  services.runtime.info(
    "The runner holds the agent's jail: sudo without a password, its programs, and namespaces.",
  );
}
