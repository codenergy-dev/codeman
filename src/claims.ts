import { LAYOUT } from "./store/layout.ts";
import type { Fields, Query, Store, StoredDocument, StoreReader } from "./store/store.ts";

/**
 * Claims (decision 2 of the plan to start a task's next run when it finishes): a task a workflow
 * run works on, from its `select` to its `release-pod` job, which no other run's `select` picks
 * meanwhile. `select` writes them in the transaction that forms its batches (`exchange` in
 * `board.ts`); `release-pod` ends its own run's; one left behind expires. See
 * docs/runs/runs-and-jobs.md#claims.
 */
export interface Claim {
  /** `owner/name`, lowercase. */
  repository: string;
  number: number;
  /** The workflow run that holds it, and the attempt that picked the task. */
  workflowRun: string;
  attempt: number;
  claimedAt: Date;
  expiresAt: Date;
  /** Another run's `select` skipped the task while it had new commands. */
  wanted: boolean;
}

/** A task's claim: its organization's, named by its repository and number. */
export function claimPath(repository: string, number: number): string {
  const name = repository.toLowerCase();
  return LAYOUT.claim(name.slice(0, name.indexOf("/")), `${name}#${number}`);
}

export function claimFields(claim: Claim): Fields {
  return {
    repository: claim.repository.toLowerCase(),
    number: claim.number,
    workflowRun: claim.workflowRun,
    attempt: claim.attempt,
    claimedAt: claim.claimedAt,
    expiresAt: claim.expiresAt,
    wanted: claim.wanted,
  };
}

/** A claim as its document holds it; undefined when it is not one. */
export function parseClaim(document: StoredDocument): Claim | undefined {
  const { repository, number, workflowRun, attempt, claimedAt, expiresAt, wanted } =
    document.fields;
  if (typeof repository !== "string" || typeof number !== "number") return undefined;
  if (typeof workflowRun !== "string" || !(expiresAt instanceof Date)) return undefined;
  return {
    repository,
    number,
    workflowRun,
    attempt: typeof attempt === "number" ? attempt : 1,
    claimedAt: claimedAt instanceof Date ? claimedAt : expiresAt,
    expiresAt,
    wanted: wanted === true,
  };
}

/**
 * The query of a repository's claims: equality only, which Firestore's automatic indexes serve;
 * the expired ones are left out after reading.
 */
export function claimsQuery(repository: string): { path: string; query: Query } {
  const name = repository.toLowerCase();
  return {
    path: LAYOUT.claims(name.slice(0, name.indexOf("/"))),
    query: { where: [{ field: "repository", op: "==", value: name }] },
  };
}

/** Each document of a repository's claims, with its claim when it is one; expired ones too. */
export async function readClaims(
  reader: StoreReader,
  repository: string,
): Promise<{ document: StoredDocument; claim: Claim | undefined }[]> {
  const { path, query } = claimsQuery(repository);
  const documents = await reader.query(path, query);
  return documents.map((document) => ({ document, claim: parseClaim(document) }));
}

/** The repository's claims that hold at `now`, by task number. */
export async function claimsOf(
  reader: StoreReader,
  repository: string,
  now: Date,
): Promise<Claim[]> {
  return (await readClaims(reader, repository))
    .flatMap(({ claim }) => (claim && claim.expiresAt > now ? [claim] : []))
    .sort((a, b) => a.number - b.number);
}

export type EndedClaim =
  | { status: "ended"; claim: Claim }
  | { status: "other"; claim: Claim }
  | { status: "none" };

/**
 * Ends the task's claim if `workflowRun` holds it: another run's claim, which a later `select`
 * wrote once this one's expired, stays.
 */
export function endClaim(
  store: Store,
  task: { repository: string; number: number; workflowRun: string },
): Promise<EndedClaim> {
  const path = claimPath(task.repository, task.number);
  return store.transaction(async (tx) => {
    const document = await tx.get(path);
    const claim = document && parseClaim(document);
    if (!document || !claim) return { status: "none" };
    if (claim.workflowRun !== task.workflowRun) return { status: "other", claim };
    tx.write({ op: "delete", path, if: { version: document.version } });
    return { status: "ended", claim };
  });
}
