---
status: pending
created_at: 2026-12-04T23:50:00-03:00
updated_at: 2026-12-04T23:50:00-03:00
commit: f164906
---

# Count a pod's cost by its requests

## Goal

A pod's time is charged by what each agent's requests used, and the time the GPU waited is shown on its own. A maintainer can then see, for each task and each agent, what inference cost and what an idle GPU cost, and tune their pipeline and profiles with it.

## Context

- **Today** ([shared pods](../inference/pods.md#splitting), `podShares` in [`src/gateway/usage.ts`](../../src/gateway/usage.ts)), each second of a pod is split evenly among the runs open on it, and a second without a run among the tasks that keep the pod. A run pays for its seconds whether or not its agent sends requests.
- **Team mode** ([plan](2026-12-02-team-mode.md), decision 38) puts several agents of one task on one pod. With today's split, a task with a team pays a larger part of a pod it shares with other tasks, and nothing tells inference from waiting. That plan left the split as it is, for this one.
- **The maintainer's view (2026-12-04).** An agent's GPU cost should be the sum of its requests' processing, from the exact start to the exact end of each, split when requests are processed in parallel on the pod, and not charged while a request waits in a queue. The time the GPU processes nothing should be counted on its own and split among the tasks that hold the pod, so that its cost is explicit: it shows where a pipeline or a profile can be improved.
- **What exists:**
  - The gateway sees every request and records its start, first byte, end and tokens (`RequestRecord`).
  - It already splits a Serverless worker's busy time among the runs that used it at once (`busySpans`, `busyShares`).
  - It enforces each run's limit as its share grows, and `close-key` reads each run's share from it.
  - Pods with different gateways never mix: the gateway's SHA-256 is part of the pod's settings ([pods](../inference/pods.md)).
- **What the gateway cannot see today.** It forwards each request to the engine at once. A request beyond the engine's parallel requests waits in the engine's queue, so the gateway cannot tell waiting from processing.

## Decisions

These need an answer before work starts. Each has a recommendation.

1. **How the start of processing is measured.**
   - (a) The gateway keeps its own queue, at the engine's parallel requests (`num-parallel` or `max-num-seqs`, or 1 for the Ollama families served one request at a time). A request is processed from when the gateway forwards it to its end. The engine's queue then stays empty.
   - (b) From when the request reaches the gateway to its end. Simpler, but a request that waits pays its wait.
   - (c) From the engine's metrics. vLLM's are aggregates, not per request; Ollama has none.

   **Recommendation: (a).** It measures what the maintainer asked, and the same queue also shows how long requests wait, which is worth reporting.
2. **How a second of processing is split among the requests processed in it.**
   - (a) Evenly.
   - (b) By tokens, as a long prompt uses the GPU more than a short one.

   **Recommendation: (a)**, as the pod's seconds and the Serverless worker's are split today. Tokens can weigh it later if the figures show a need.
3. **How an idle second is split.** A second when the pod has runs open and processes no request:
   - (a) evenly among the tasks with a run open on the pod, then the task's part evenly among its open runs, so each run's limit still bounds what it pays;
   - (b) evenly among the open runs.

   **Recommendation: (a)**, as the maintainer said: the tasks that hold the GPU share its idle time, however many agents each runs.
4. **The pod's start.** The time from a pod's creation to its first run's start, when the model loads, is charged today to the runs that waited for it.
   - (a) Keep charging it to them, as its own figure: start.
   - (b) Count it as idle.

   **Recommendation: (a).** A start depends on the image, the model and the provider, not on the pipeline: kept apart, it is easier to act on.
5. **Where the figures are shown.**
   - (a) The ledger keeps each pod run's processing, idle and start costs, besides its total. The spend table shows them in its notes, by task. The run comment gives each agent's processing and its requests' waiting time.
   - (b) Only the totals, as today.

   **Recommendation: (a).** The new ledger fields are optional, so older runs still read. This changes a storage schema, which AGENTS.md asks the maintainer to approve.
6. **Serverless.** Its worker is billed while busy and for an idle timeout after each request, and the gateway already splits it.
   - (a) Out of scope, unchanged.
   - (b) Report its idle timeout as idle, in the same terms.

   **Recommendation: (a)**, to keep this plan to pods.

## Steps

To be detailed once the decisions are answered. Expected outline:

1. The gateway's queue at the engine's parallel requests, with the processing and waiting times of each request.
2. The new split: processing among requests, idle among tasks then runs, start and kept time as today. The parts of every second still add up to the pod's price.
3. Limits: each run's limit bounds its processing, idle and start together, as the gateway enforces it now.
4. `close-key`, the ledger's new fields, the spend table and the run comment.
5. Tests: the split's arithmetic, with parallel, queued and idle seconds, and the sum of the parts equal to the pod's time; a team of agents on one pod; a pod shared by two tasks.
6. Docs: pods, spend, budget, the glossary, and an upgrade entry.
7. Complete once the e2e suite passed on GitHub Actions.

## Out of scope

- Weighting a second by tokens (decision 2).
- Serverless and OpenRouter, whose costs come from their providers (decision 6).
- Changing `concurrency`, capacity or the engines' parallel requests: [team mode](2026-12-02-team-mode.md) settled them.
