import type { AttachmentProblem, MissingAttachment } from "./attachments.ts";
import type { Manifest } from "./collect.ts";
import { isKind } from "./kinds.ts";
import type { Parsed } from "./output.ts";
import type { MissingTools } from "./tools/agent.ts";

export const MAX_PLAN_BYTES = 256 * 1024;

/**
 * Checks a planning result: the plan must be one regular text file at the expected path. Other
 * changes are not applied; they are reported as ignored.
 */
export function checkPlanResult(
  manifest: unknown,
  planPath: string,
): Parsed<{ ignored: string[] }> {
  if (!isManifest(manifest)) return { ok: false, error: "The agent's manifest is malformed." };
  const plan = manifest.changes.find((change) => change.path === planPath);
  if (!plan || plan.status === "deleted") {
    return { ok: false, error: `The agent did not write the plan at ${planPath}.` };
  }
  if (plan.type !== "file") return { ok: false, error: `${planPath} is not a regular file.` };
  if ((plan.size ?? 0) > MAX_PLAN_BYTES) {
    return { ok: false, error: `${planPath} is larger than ${MAX_PLAN_BYTES / 1024} KiB.` };
  }
  const ignored = manifest.changes
    .filter((change) => change.path !== planPath)
    .map((change) => change.path);
  return { ok: true, value: { ignored } };
}

/** Decodes UTF-8 strictly, so binary content is rejected rather than mangled. */
export function decodeText(content: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return undefined;
  }
}

export function isManifest(value: unknown): value is Manifest {
  if (typeof value !== "object" || value === null) return false;
  const manifest = value as Partial<Manifest>;
  return (
    manifest.version === 1 &&
    Array.isArray(manifest.changes) &&
    manifest.changes.every(
      (change) =>
        typeof change === "object" &&
        change !== null &&
        typeof change.path === "string" &&
        ["added", "modified", "deleted"].includes(change.status),
    )
  );
}

const PROBLEM_KINDS: readonly AttachmentProblem["kind"][] = [
  "too-many",
  "too-large",
  "over-total",
  "refused",
  "failed",
  "timed-out",
  "not-extracted",
  "partly-extracted",
];

/** The manifest's missing attachments that have the expected shape; others are left out. */
export function missingAttachmentsOf(manifest: Manifest): MissingAttachment[] {
  const listed: unknown = manifest.attachments;
  if (!Array.isArray(listed)) return [];
  return listed.filter((item): item is MissingAttachment => {
    if (typeof item !== "object" || item === null) return false;
    const { name, url, problem } = item as Partial<MissingAttachment>;
    return (
      typeof name === "string" &&
      typeof url === "string" &&
      typeof problem === "object" &&
      problem !== null &&
      PROBLEM_KINDS.includes(problem.kind) &&
      (problem.kind !== "refused" ||
        problem.reference === undefined ||
        (typeof problem.reference === "string" && problem.reference.startsWith("https://")))
    );
  });
}

const MISSING_TOOLS_REASONS: readonly MissingTools["reason"][] = ["unserved", "pod", "start"];

/**
 * The generator tools the agent went without, from its manifest, when they read well: undefined
 * for an older manifest, which has none, and for one that does not.
 */
export function missingToolsOf(manifest: Manifest): MissingTools | undefined {
  const listed: unknown = manifest.missingTools;
  if (typeof listed !== "object" || listed === null) return undefined;
  const { kinds, reason, profiles } = listed as Partial<MissingTools>;
  if (!Array.isArray(kinds) || kinds.length === 0) return undefined;
  const read: unknown[] = kinds;
  if (!read.every((kind) => typeof kind === "string" && isKind(kind) && kind !== "text")) {
    return undefined;
  }
  if (reason === undefined || !MISSING_TOOLS_REASONS.includes(reason)) return undefined;
  if (
    profiles !== undefined &&
    (!Array.isArray(profiles) || !profiles.every((profile) => typeof profile === "string"))
  ) {
    return undefined;
  }
  return { kinds, reason, ...(profiles !== undefined ? { profiles } : {}) };
}
