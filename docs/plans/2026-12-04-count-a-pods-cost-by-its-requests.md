---
status: completed
created_at: 2026-12-04T23:50:00-03:00
updated_at: 2026-12-06T16:52:00-03:00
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

Answered on 2026-12-05: the maintainer approved each recommendation.

1. **How the start of processing is measured.**
   - (a) The gateway keeps its own queue, at the engine's parallel requests (`num-parallel` or `max-num-seqs`, or 1 for the Ollama families served one request at a time). A request is processed from when the gateway forwards it to its end. The engine's queue then stays empty.
   - (b) From when the request reaches the gateway to its end. Simpler, but a request that waits pays its wait.
   - (c) From the engine's metrics. vLLM's are aggregates, not per request; Ollama has none.

   **Answer: (a).** It measures what the maintainer asked, and the same queue also shows how long requests wait, which is worth reporting.
2. **How a second of processing is split among the requests processed in it.**
   - (a) Evenly.
   - (b) By tokens, as a long prompt uses the GPU more than a short one.

   **Answer: (a)**, as the pod's seconds and the Serverless worker's are split today. Tokens can weigh it later if the figures show a need.
3. **How an idle second is split.** A second when the pod has runs open and processes no request:
   - (a) evenly among the tasks with a run open on the pod, then the task's part evenly among its open runs, so each run's limit still bounds what it pays;
   - (b) evenly among the open runs.

   **Answer: (a)**, as the maintainer said: the tasks that hold the GPU share its idle time, however many agents each runs.
4. **The pod's start.** The time from a pod's creation to its first run's start, when the model loads, is charged today to the runs that waited for it.
   - (a) Keep charging it to them, as its own figure: start.
   - (b) Count it as idle.

   **Answer: (a).** A start depends on the image, the model and the provider, not on the pipeline: kept apart, it is easier to act on.
5. **Where the figures are shown.**
   - (a) The ledger keeps each pod run's processing, idle and start costs, besides its total. The spend table shows them in its notes, by task. The run comment gives each agent's processing and its requests' waiting time.
   - (b) Only the totals, as today.

   **Answer: (a).** The new ledger fields are optional, so older runs still read. This changes a storage schema, which AGENTS.md asks the maintainer to approve.
6. **Serverless.** Its worker is billed while busy and for an idle timeout after each request, and the gateway already splits it.
   - (a) Out of scope, unchanged.
   - (b) Report its idle timeout as idle, in the same terms.

   **Answer: (a)**, to keep this plan to pods.

## Choices made while implementing

Not asked; sensible defaults, recorded for the review.

1. **The queue's width** is what the gateway's [fit](../glossary.md#fit) reports as served: `OLLAMA_NUM_PARALLEL` from the pod's settings, the derived one included, 1 when unset or for a family Ollama serves one request at a time; vLLM's `max-num-seqs`. A gateway with no fit, as the agent job's for Serverless, forwards every request at once, as before.
2. **One queue per pod**, first come, first served, across runs and tasks. No task is favoured: the requests of a team's agents and of other tasks wait in the order they arrived.
3. **Only completions wait.** `POST /v1/chat/completions` and `POST /v1/completions` take a place in the queue; `GET /v1/models` is forwarded at once, and its milliseconds count as processing like any request's.
4. **Processing within the run's time.** A request counts from its forward to its end, and only while its run is open on the gateway: a request that still streams after its run ended or stopped costs nothing more, since the run's figures were read at its end.
5. **Start.** A second when no run is open on the gateway, and runs whose cost started earlier wait for their own start on it, is start time, split evenly among them: in practice, from the pod's creation to its first run's start. A run that opens seconds after another, while the other is open, pays nothing for those seconds. The minutes that `close-key` adds back on Salad, when Salad no longer tells when it began billing the pod, are start time too.
6. **Each run at its own price**, as today: a run's part of a second is at its `pricePerSecond`, which every run on a pod shares.
7. **What is reported.** The gateway reports, for each run on a pod, its processing, idle and start costs in USD, which add up to its cost, and its requests' processing and waiting times in milliseconds, each a sum over its requests. The ledger keeps the three costs (decision 5). The spend row keeps the costs and both times, so the run comment can show them. `close-key` gives them in one output, `pod-time`, a JSON object, which `apply` reads; a team's `apply` reads each agent's from `team-close-key`'s `closed`.
8. **vLLM's own waits.** vLLM may still hold a request it was given when its K/V cache is full ([preemption](../web/vllm/optimization-and-tuning.md)); the gateway cannot see it, and counts that wait as processing. The docs say so.
9. **Older gateways** (Codeman's images from before the bootstrap, which serve one run) report none of the figures: the run's cost is as before, and the spend table and the run comment show no split for it.
10. **e2e.** The figures could be checked only in a scenario whose pod serves a model, which needs the `ollama` or `vllm` Docker profile. Without one, no pod serves, so the e2e fakes and scenarios are not extended; the unit tests cover the split, and the existing `ledger.split-pod` check still holds, since the parts add up to the same total.

## Steps

1. **Plan.** This file, detailed, `in progress`. Done when committed.
2. **The split** (`src/gateway/usage.ts`). A pure function, `podSplit`, replaces `podShares`: from the runs (task, cost start, start on the gateway, end, price), their requests' processing spans, the kept spans and `now`, it gives each run's processing, idle and start costs and each keeping task's kept cost, in one sweep over the times where something changes. Done when unit tests cover parallel, queued and idle seconds, a start, kept time, a team's agents on one pod, a pod shared by two tasks, and the sum of the parts equal to the pod's price over the time it was used or kept.
3. **The queue** (`src/gateway/gateway.ts`, `src/gateway/main.ts`). The gateway holds completions beyond its parallel requests, records when it forwards each (`forwarded`), frees the place when the response ends, and drops a request cancelled or stopped while waiting from the queue. `main.ts` sets the width from the fit. Done when unit tests cover the order, the limit, a request cancelled while waiting, a run stopped while its request waits, and a streamed request kept alive while it waits.
4. **Costs and limits** (`src/gateway/gateway.ts`). A run's cost is its processing, idle and start together; the budget cut-off, `GET /run`, the deadline and `/admin/end` read it. `/admin/end` also reports the run's figures (`podTime`). Done when unit tests show a run stopped with 402 once its processing, idle and start reach its limit, and the figures `/admin/end` reports.
5. **`close-key` and the ledger** (`src/inference/selfhosted.ts`, `src/steps/keys.ts`, `src/ledger.ts`, `src/budget.ts`). `RunUsage` gains `podTime`; the Salad credit counts as start; `close-key` logs the figures and outputs `pod-time`; the ledger writes `processingCost`, `idleCost` and `startCost` on a closed pod run, and reads them back as optional. Done when unit tests cover a shared pod's close, the credit, and older ledger runs without the fields.
6. **The spend table and the run comment** (`src/spend.ts`, `src/status.ts`, `src/steps/apply.ts`, `src/steps/team.ts`, `src/i18n/`, `action.yml`, `.github/workflows/stage.yml` and `team.yml`). The spend row keeps the figures; a note under the table gives the task's processing, idle and start costs and its requests' processing and waiting times; the run comment's note gives the run's; a team's run comment gives each agent's in its section, and `team-close-key` sums them for the team's row. Done when unit tests cover the notes, the folded rows, rows without the figures, and a team's sections.
7. **Docs.** Pods (splitting, closing a run), self-hosted (the gateway, the queue, the budget cut-off), spend, budget, pod engines and teams (requests wait in the gateway's queue), the data layout, the glossary (inference time, idle time, start time, waiting time), and an upgrade entry. Done when they match the code.
8. **Checks.** `npm test`, lint, typecheck, `dist/` rebuilt; e2e scenarios without a Docker profile that touch `apply` and a team, run locally. Done when they pass.
9. **Complete** once the e2e suite passed on GitHub Actions.

### Progress

- 2026-12-05: steps 1 to 8 done. `npm test`, lint and typecheck pass; `dist/` is rebuilt. Locally, `team/two-members` (231 s) and `happy-path/openrouter-to-done` (231 s) passed. Only step 9 remains: the full e2e suite on GitHub Actions, whose pod scenarios (`ollama` and `vllm` profiles) are the first to run the queue and the split on a pod that serves a model.
- 2026-12-06: step 9 done: the whole e2e suite passed on GitHub Actions, its pod scenarios included.

## Out of scope

- Weighting a second by tokens (decision 2).
- Serverless and OpenRouter, whose costs come from their providers (decision 6).
- Changing `concurrency`, capacity or the engines' parallel requests: [team mode](2026-12-02-team-mode.md) settled them.
