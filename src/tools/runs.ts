import { decrypt } from "../crypto.ts";
import { isKind } from "../kinds.ts";
import type { GeneratorKind } from "../settings.ts";
import type { ToolPodAccess } from "./agent.ts";

// The runs `open-key` opens on the pods of a run's tools outside the agent's instance (decision 4
// of the plan for generators), as the key jobs and the agent job pass them on.

/**
 * A tool pod's run, as `open-key` gives it on (`tool-runs`) to the agent, `close-key` and
 * `release-pod`: no secret. Its token travels apart, encrypted (`encrypted-tool-keys`).
 */
export interface ToolRun {
  /** Its pod's place in the `inference` input's `tools`, from 0. */
  index: number;
  /** The tool profiles it serves, and their kinds. */
  profiles: string[];
  kinds: GeneratorKind[];
  /** Its run's ID in the ledger. */
  run: string;
  /** What `close-key` ends it with. */
  handle: string;
  /** Its pod's gateway API, whose generator routes the tools call. */
  baseUrl: string;
}

/** `tool-runs`, as `open-key` writes it; empty when the run has none. */
export function parseToolRuns(text: string): ToolRun[] {
  if (text.trim() === "") return [];
  const value: unknown = JSON.parse(text);
  const invalid = () => new Error("Input tool-runs is not a list of the tools' pods' runs.");
  if (!Array.isArray(value)) throw invalid();
  return value.map((one: Partial<Record<keyof ToolRun, unknown>> | null) => {
    const { index, profiles, kinds, run, handle, baseUrl } = one ?? {};
    const strings = (list: unknown) =>
      Array.isArray(list) && list.length > 0 && list.every((item) => typeof item === "string");
    if (
      !Number.isInteger(index) ||
      (index as number) < 0 ||
      !strings(profiles) ||
      !strings(kinds) ||
      !(kinds as string[]).every((kind) => isKind(kind) && kind !== "text") ||
      typeof run !== "string" ||
      typeof handle !== "string" ||
      typeof baseUrl !== "string"
    ) {
      throw invalid();
    }
    return {
      index: index as number,
      profiles: profiles as string[],
      kinds: kinds as GeneratorKind[],
      run,
      handle,
      baseUrl,
    };
  });
}

/**
 * The agent job's access to its tools' pods, from `open-key`'s `tool-runs` and
 * `encrypted-tool-keys`; each token is masked. Empty when the run has none.
 */
export function toolPodAccess(
  runs: string,
  encrypted: string,
  secret: string,
  mask: (secret: string) => void,
): ToolPodAccess[] {
  const listed = parseToolRuns(runs);
  if (listed.length === 0) return [];
  const tokens: unknown = JSON.parse(decrypt(encrypted, secret));
  if (
    !Array.isArray(tokens) ||
    tokens.length !== listed.length ||
    !tokens.every((token) => typeof token === "string" && token !== "")
  ) {
    throw new Error("Input encrypted-tool-keys does not hold a token for each of tool-runs.");
  }
  return listed.map((run, index) => {
    const token = tokens[index] as string;
    mask(token);
    return { profiles: run.profiles, baseUrl: run.baseUrl, token };
  });
}
