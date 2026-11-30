---
status: blocked
reason: "Decision 1, how several stages per run meet per-stage profiles and batches, needs the responsible person's answer."
created_at: 2026-11-30T21:40:00-03:00
updated_at: 2026-11-30T21:40:00-03:00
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
   - **Option A (recommended):** a node goes on in the same run only when its stage resolves to the same serving key as the run's batch: the same profile, provider, model and pod settings. Otherwise the leg stops before it, and the next run's `select` batches the task for that stage, as today. With one set of settings for every stage, as on OpenRouter without profiles, the whole leg runs in one run. Batches, `concurrency` seats and pods keep their meaning.
   - **Option B:** each node resolves its own settings for its stage, for one task, and opens its own key or pod. The leg never stops for settings, but bypasses batches and `concurrency`, and may create a pod for one task.
   - **Option C:** several stages per run only for pipelines without pod profiles; pod tasks keep one node per run.
   - **Recommendation:** A. It keeps every guarantee of batches and pods, and gives the whole leg to the common case.

Not asked, with a sensible default, for the review:

2. **Who decides whether a node works.** `start` becomes a Codeman step, with an OIDC token: `select` records in the claim the leg it starts (the nodes from the resume point on, and their `needs` within Codeman's nodes). A node works when it is in the leg, no node it comes after stopped the flow, and the route chose it if it is routed. `start` marks it working in the claim, in a transaction.
3. **Each node's context.** The first node reads `select`'s context. A later node's `start` rebuilds it from the issue and the branch, as `select` would for that node: the record, the state label, the branch's head, the history. It writes it as `codeman-task-<number>-<stage>`, and the result artifact becomes `codeman-result-<number>-<stage>`, since a run now holds several of each.
4. **The end of the claim.** Each working node's `release-pod` marks the node finished in the claim; one that stopped the flow marks the nodes after it idle, and the route marks the routed nodes it did not choose idle. The `release-pod` that leaves no node of the leg pending or working ends the claim, releases a kept pod, and starts the next run when the task moved. Parallel branches of the graph thus never end the claim early.
5. **Pods between nodes.** `close-key` keeps the pod while the task goes on (`continues`), and the next node's `open-key` joins it, as a next run does today.
6. **Answers and accepts.** `select` predicts the task's resume point after them, from the pure `applyCommands` and `afterAccept`; `settle` records in the claim whether it succeeded, and the leg starts in the same run only then.
7. **The claim's expiry** grows by each node's reservation when it starts working.

## Steps

1. **Plan.** This file, reviewed, decision 1 answered.
2. **The claim's leg.** `src/claims.ts`: the leg, its nodes' states, the transactions of `start` and `release-pod`, and the end of the claim. Unit tests for chains and parallel branches.
3. **`start` as a Codeman step.** The decision, the context rebuilt for later nodes, the settings check of decision 1.
4. **`stage.yml`.** `start` with its token, per-node artifacts, `release-pod` ending the claim only at the end of the leg.
5. **`settle`.** The leg after answers and accepts.
6. **e2e.** The simulator's scenarios adapted to several stages per run, and one that goes route → code → test → review in one run.
7. **Docs.** The pipeline, runs and jobs, claims, the upgrade guide.

## Out of scope

- Starting no runner for idle nodes, an optimization to verify on the maintainer's test repositories first.
- Team mode, checks and stage instructions (plans 3 to 5).
