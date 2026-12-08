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
  /**
   * The run's leg through the task's pipeline (docs/tasks/pipeline.md): the node due next, which
   * `select` admitted when it is `first`; and what each node of the run decided. Absent for a
   * task that only `settle` works on.
   */
  leg?: ClaimLeg | undefined;
}

/** What a node of the run decided: it works, it is idle, or it worked and finished. */
export type NodeState = "working" | "idle" | "finished";

export interface ClaimLeg {
  /** The node due next; undefined once none is. */
  next?: string | undefined;
  /** The node `select` admitted, which needs no admission of its own. */
  first: string;
  /** `settle` works on the task first: the first node rebuilds its context after it. */
  settle: boolean;
  nodes: Record<string, NodeState>;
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
    // Text, as the board's offers: what the leg holds may grow.
    ...(claim.leg ? { leg: JSON.stringify(claim.leg) } : {}),
  };
}

/** A claim as its document holds it; undefined when it is not one. */
export function parseClaim(document: StoredDocument): Claim | undefined {
  const { repository, number, workflowRun, attempt, claimedAt, expiresAt, wanted, leg } =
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
    ...(typeof leg === "string" ? { leg: parseLeg(leg) } : {}),
  };
}

function parseLeg(text: string): ClaimLeg | undefined {
  try {
    const value = JSON.parse(text) as Partial<ClaimLeg>;
    if (typeof value.first !== "string" || typeof value.nodes !== "object" || !value.nodes) {
      return undefined;
    }
    return {
      first: value.first,
      settle: value.settle === true,
      nodes: value.nodes,
      ...(typeof value.next === "string" ? { next: value.next } : {}),
    };
  } catch {
    return undefined;
  }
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

/** What a node's `start` found in the claim. */
export type NodeDecision =
  | { works: true; first: boolean; settle: boolean; claim: Claim }
  | { works: false; why: "no-claim" | "other-run" | "not-due" | "decided"; claim?: Claim };

/**
 * A node's decision, in a transaction on the claim (decision 2 of the plan to run several stages
 * per run): it works when the claim is `workflowRun`'s and the node is the one due next, which it
 * has not decided yet; then it is marked working, and the claim lasts at least until `until`.
 * Otherwise it is marked idle, when the claim is the run's. `admit` runs before the write, for a
 * node other than the first: when it returns false, the node is idle and the claim is the caller's
 * to end.
 */
export function decideNode(
  store: Store,
  task: { repository: string; number: number; workflowRun: string; stage: string; until: Date },
  admit?: (claim: Claim) => Promise<boolean>,
): Promise<NodeDecision> {
  const path = claimPath(task.repository, task.number);
  return store.transaction(async (tx) => {
    const document = await tx.get(path);
    const claim = document && parseClaim(document);
    if (!document || !claim) return { works: false, why: "no-claim" };
    if (claim.workflowRun !== task.workflowRun || !claim.leg) {
      return { works: false, why: "other-run", claim };
    }
    const leg = claim.leg;
    const mark = (state: NodeState, more: Partial<Claim> = {}) =>
      tx.write({
        op: "set",
        path,
        fields: claimFields({
          ...claim,
          ...more,
          leg: { ...leg, nodes: { ...leg.nodes, [task.stage]: state } },
        }),
        if: { version: document.version },
      });
    if (leg.nodes[task.stage]) return { works: false, why: "decided", claim };
    if (leg.next !== task.stage) {
      mark("idle");
      return { works: false, why: "not-due", claim };
    }
    const first = leg.first === task.stage;
    if (!first && admit && !(await admit(claim))) return { works: false, why: "not-due", claim };
    mark("working", { expiresAt: task.until > claim.expiresAt ? task.until : claim.expiresAt });
    return { works: true, first, settle: leg.settle, claim };
  });
}

/**
 * A working node finished, in a transaction on the claim: it is marked finished, and the leg goes
 * on when the task goes on and `next`, the node due now, has not decided yet in this run; then
 * `next` is due, and the claim stays. Otherwise the claim is the caller's to end.
 */
export function finishNode(
  store: Store,
  task: { repository: string; number: number; workflowRun: string; stage: string },
  next: string | undefined,
): Promise<{ goesOn: boolean; claim?: Claim }> {
  const path = claimPath(task.repository, task.number);
  return store.transaction(async (tx) => {
    const document = await tx.get(path);
    const claim = document && parseClaim(document);
    if (!document || !claim || claim.workflowRun !== task.workflowRun || !claim.leg) {
      return { goesOn: false, ...(claim ? { claim } : {}) };
    }
    const nodes = { ...claim.leg.nodes, [task.stage]: "finished" as const };
    const goesOn = next !== undefined && next !== task.stage && nodes[next] === undefined;
    tx.write({
      op: "set",
      path,
      fields: claimFields({
        ...claim,
        leg: { ...claim.leg, nodes, settle: false, ...(goesOn ? { next } : { next: undefined }) },
      }),
      if: { version: document.version },
    });
    return { goesOn, claim };
  });
}

/** What a node whose `when` is false found in the claim. */
export type SkipDecision =
  | { skipped: true; next: string | undefined; claim: Claim }
  | { skipped: false; why: "no-claim" | "other-run" | "not-due" | "decided"; claim?: Claim };

/**
 * A node whose `when` is false, in a transaction on the claim (docs/tasks/checks-and-hooks.md): it
 * is idle in this run. When it is the node due next, it is skipped: `following()`, the node after
 * it in its leg, becomes due when it has not decided yet in this run; otherwise none is, and the
 * claim is the caller's to end.
 */
export function skipNode(
  store: Store,
  task: { repository: string; number: number; workflowRun: string; stage: string },
  following: () => Promise<string | undefined>,
): Promise<SkipDecision> {
  const path = claimPath(task.repository, task.number);
  return store.transaction(async (tx) => {
    const document = await tx.get(path);
    const claim = document && parseClaim(document);
    if (!document || !claim) return { skipped: false, why: "no-claim" };
    if (claim.workflowRun !== task.workflowRun || !claim.leg) {
      return { skipped: false, why: "other-run", claim };
    }
    const leg = claim.leg;
    if (leg.nodes[task.stage]) return { skipped: false, why: "decided", claim };
    const nodes = { ...leg.nodes, [task.stage]: "idle" as const };
    const due = leg.next === task.stage;
    const after = due ? await following() : undefined;
    const next = after !== undefined && nodes[after] === undefined ? after : undefined;
    tx.write({
      op: "set",
      path,
      fields: claimFields({
        ...claim,
        leg: { ...leg, nodes, ...(due ? { next } : {}) },
      }),
      if: { version: document.version },
    });
    return due ? { skipped: true, next, claim } : { skipped: false, why: "not-due", claim };
  });
}

/**
 * Whether a check node works in this run (docs/tasks/checks-and-hooks.md): the task's claim is the
 * run's, and its leg has not ended. A check is no node of the leg, so it writes nothing.
 */
export async function checkWorks(
  store: StoreReader,
  task: { repository: string; number: number; workflowRun: string },
): Promise<{ works: boolean; why?: string }> {
  const document = await store.get(claimPath(task.repository, task.number));
  const claim = document && parseClaim(document);
  if (!claim) return { works: false, why: "the task has no claim: its leg ended" };
  if (claim.workflowRun !== task.workflowRun || !claim.leg) {
    return { works: false, why: "another run claims the task" };
  }
  if (claim.leg.next === undefined) return { works: false, why: "its leg ended" };
  return { works: true };
}
