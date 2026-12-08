---
status: completed
created_at: 2026-11-30T21:40:00-03:00
updated_at: 2026-12-03T22:40:00-03:00
commit: 7499fdf
---

# Run several stages per run

## Goal

In one workflow run, a task goes through its pipeline from its resume point until a node stops the flow: a gate, `blocked`, `partial`, `changes`, or the end of its leg. Route, code, test and review can then run one after another in a single run, as the graph GitHub draws shows.

## Context

- This is the second half of child plan 2 of the [umbrella plan to declare the task pipeline](2026-11-29-declare-the-task-pipeline.md), split off by decision 1 of the [plan to run the task pipeline](2026-11-30-run-the-task-pipeline.md), on whose branch this one is cut.
- That plan built the graph, entries, the resume point, the record per node, `stage.yml` nodes with a `start` job, and `settle` in `select.yml`. One node works per run; every other node is idle.
- Today a task's run holds one [claim](../runs/runs-and-jobs.md#claims), from `select` to the working node's `release-pod`, and one context, written by `select` for that node.
- `select` batches tasks per stage: a profile's `stages` condition and its count decide which pod or key serves the run, and how many tasks share it ([profiles](../settings/profiles.md), [batches](../runs/batches.md)). A run that goes through several stages may need several profiles.

## Decisions

1. **Several stages, several profiles.** A run that goes on from one node to the next may reach a stage that another profile serves, or that the run's batch does not.
   - The options were: A, go on only when the next stage resolves to the batch's serving key; B, each node opens its own key or pod for one task; C, several stages per run only without pod profiles.
   - **Answer (2026-12-01): admit each node on demand.** Each node resolves the profile of its own stage when it is about to work, in the same run, through the same admission rules `select` uses: offers, the profiles' order, fallback, `warm-pods`, free seats from live pods, the pods `concurrency` still allows and open runs, set-aside providers, the run's claims.
     - The first node of a leg is admitted by `select`, as today. A later node is admitted when it is due, by its `start` job, which gets `id-token: write`: a Codeman job, with no LLM and no repository code.
     - It joins a live pod of the chosen key that has a free seat; or takes a new seat when `concurrency` allows and the profile serves a count of 1; or falls back to the next profile, as `select` would.
     - Otherwise the leg stops there: the task goes back to the board with its reason, and the next run resumes it at that node. A profile whose `min-tasks` is above 1, with no live pod to join, stops the leg: a single task arriving mid-run never forms a new batch alone.
     - `open-key` uses the seat the admission gave, as it uses `select`'s batch. The panel, the log lines and `open-key`'s refusals keep their meaning and wording; log lines say why an admission stopped the leg, as the lines of a profile `select` skipped do.

Not asked, with a sensible default, for the review:

2. **Who decides whether a node works.** `start` becomes a Codeman step, with an OIDC token. The claim records the node due next (`next`) and what each node of the run decided. `select` sets the first; each working node's `release-pod` sets the next from `apply`'s record, in a transaction. A node works when it is the one due, its claim is the run's, and, after the first node, its admission gives it a seat; it is idle otherwise. Admission changes this default: the route's choice and the flow's stops need no claim fields, since `apply` writes them in the record's `next`. Nodes of the run work one at a time, in the leg's order: a parallel branch's node that is not due when GitHub starts it is idle, and resumes in the next run. Two agents never commit to the task branch at once.
3. **Each node's context.** The first node reads `select`'s context. A later node's `start` rebuilds it from the issue and the branch, as `select` would for that node: the record, the state label, the branch's head, the history. It writes it as `codeman-task-<number>-<stage>`, and the result artifact becomes `codeman-result-<number>-<stage>`, since a run now holds several of each.
4. **The end of the claim.** Each working node's `release-pod` marks it finished in the claim. When the task goes on and the node due next has not decided yet in this run, the leg goes on: the claim stays, the pod stays kept, and no next run starts. Otherwise it ends the claim, releases a kept pod, and starts the next run when the task moved, as today. A node due next that already decided idle, or a back-edge to a node before it, ends the leg. When the admission of the node due next stops the leg, its `start` ends the claim and starts the next run. Since nodes decide in transactions on the claim, parallel branches never end the claim early, and never leave it open.
5. **Pods between nodes.** `close-key` keeps the pod while the task goes on (`continues`), and the next node's admission counts its free seat, as it counts any live pod's: when the next stage's profile chose the same key, `open-key` joins it. A kept pod of another key idles out, as one kept for a next run that never comes does today.
6. **Answers and accepts.** `select` predicts the task's resume point after them: the `decisions` entry once every decision is answered, or, after an accept, the node a blocked task stopped at. It admits the task for that node with its batches, and gives the task to both `settle` and the pipeline. `settle` keeps the claim when the outcome is the predicted one, and ends it otherwise; the first node then rebuilds its context from the record `settle` wrote.
7. **The claim's expiry** grows by each node's reservation when it starts working.

## Steps

1. **Plan.** This file, reviewed, decision 1 answered (2026-12-01).
2. **The claim's leg.** `src/claims.ts`: the leg, its nodes' states, the transactions of `start` and `release-pod`, and the end of the claim. Unit tests for chains and parallel branches.
3. **Admission.** The reads and rules `select` forms batches with, in `src/admission.ts`, which `select` and a node's `start` both call; `start` as a Codeman step: the decision, the admission of a later node, its context rebuilt.
4. **`stage.yml`.** `start` with its token, per-node artifacts, `release-pod` ending the claim only at the end of the leg.
5. **`settle`.** The leg after answers and accepts.
6. **e2e.** The simulator's scenarios adapted to several stages per run; `pipeline/one-run-route-to-review` and `pipeline/leg-stops-at-busy-profile`.
7. **Docs.** The pipeline, runs and jobs, claims, the upgrade guide.
8. **Complete.** Set `completed` once the e2e suite passed on GitHub Actions.

## Out of scope

- Starting no runner for idle nodes, an optimization to verify on the maintainer's test repositories first.
- **Pre-warming the next node's pod**: a provisional lease on the next stage's pod while the previous node works. A suggested improvement only; it needs review and a plan of its own.
- Team mode, checks and stage instructions (plans 3 to 5).

## Progress

- 2026-12-01: steps 1 to 7 are done (`4a24cc9` to the commit that rebuilds `dist/`). `npm test`, lint and typecheck pass, but for `src/gateway/bootstrap.test.ts`'s python3 download, which fails on this machine before these changes too.
- Choices made while building, within the decisions above:
  - Admission reuses `formBatches`' order and `keySeats`' seats through `readSeats` in `src/admission.ts`, which `select` now calls too; `admitNode` adds only the rule for a task arriving alone. The board's transaction stays `select`'s: a node's admission writes nothing but its claim, and the board when its leg stops.
  - The claim's `next`, set by `select` and by each working node's `release-pod` from `apply`'s new `next` output, decides which node works; the record's `next` stays the source of the leg's order.
  - A node's run in the ledger is `{workflow run}-{attempt}-{stage}-{task}` after the first node, which keeps select's ID; the task stays last, as the ledger reads it.
  - After an earlier node of the same workflow run, `apply` takes the run's cost from `close-key`, since the ledger's costs by workflow run sum the nodes'.
  - A task `settle` works on goes on at the node `select` predicted, admitted on demand by its `start` like a later node, which also sets its state label.
  - The templates stay version 7: each node already grants `start` its permissions.
  - A kept pod of another key than the next node's idles out, as one kept for a next run that never comes does today.
- Step 6, locally on 2026-12-01: `pipeline/one-run-route-to-review` and `pipeline/leg-stops-at-busy-profile` pass in the simulator. The first run of the former found that `open-key` refused a later node's ledger run ID, fixed in `c60af04`.
- Step 8, on GitHub Actions on 2026-12-03: the first suite failed three scenarios.
  - `budgets/wrap-up-at-the-reserve-on-a-pod`: with `warm-pods: first`, a later node's admission took the top level, off pods, for a warm pod, and ran the code node on OpenRouter instead of its profile's new pod. Since `16acbea`, only an offer on a pod is warm, as in `select`.
  - `budgets/routing-quiet`: a route node after `settle` that the month's budget refused went back to `routing`, its own state, instead of `ready`. Since `d0c8137`, a later node's context keeps the state the task had before it.
  - `parallel/short-task-goes-on` still expected one stage per run; since `78c0efc`, its short task is done after its next run.
- Step 8: with these fixes, the whole suite passed on GitHub Actions on 2026-12-03.
