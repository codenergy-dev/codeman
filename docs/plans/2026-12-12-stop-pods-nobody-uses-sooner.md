---
status: pending
created_at: 2026-12-12T12:31:32-03:00
updated_at: 2026-12-12T14:41:00-03:00
commit: 50256fe
---

# Stop pods nobody uses sooner

## Goal

A pod's gateway learns, from a periodic sign of life of the job that uses each run, when that job is gone, so a pod nobody uses stops within minutes instead of the 45 it may take now.

## Context

Asked by the maintainer on 2026-12-12: a pod should stay up while a stage uses it, and for the next stage that may use it, and no longer.

How a pod knows it is used today ([timers](../inference/pods.md#timers), [self-termination](../inference/pods.md#self-termination)):

| Case | How long the pod stays without use |
| --- | --- |
| The `agent` job dies and `close-key` never runs: a forced cancel, which skips `always()` ([workflow runs](../web/github/rest-api-endpoints-for-workflow-runs.md)), or an `open-key` that died after `POST /admin/run` but before it gave its `handle` | The gateway stops the run after 30 minutes without a request (`runIdleMs`), then waits 15 more (`keptIdleMs`) for a `close-key` that never comes: up to 45 minutes after the last request |
| The run closed, and the task goes on to its next node or run | The keep lease and the gateway's wait, 15 minutes each ([leases](../inference/pods.md#leases)), until the next `open-key` joins |

What the code offers ([self-hosted](../inference/self-hosted.md)):

- **The 30 minutes exist because the gateway sees only the agent's requests.** An agent running a 20-minute test suite sends none; the gateway cannot tell a busy agent from a dead job.
- **A process already lives beside the agent for the whole `agent` step:** Codeman's own step, outside the sandbox, which holds the run's token and the gateway's URL (`src/steps/agent.ts`). Its `Watch` reads `GET /run` every 30 seconds for the run's spend, but only during the agent's sessions, not during the hooks or the wrap-up (`src/watch.ts`, `src/steps/supervise.ts`).
- **`GET /run` takes the run's token and is "not the agent's activity"** on purpose: it does not move the run's `lastActivity` (`src/gateway/gateway.ts`).
- **Each pipeline node opens its own run;** a team's agents each hold their own run under the task's seat ([pipeline](../tasks/pipeline.md), [teams](../tasks/teams.md)). Between two nodes, `close-key`, `apply`, `release-pod`, then the next node's `start` and `open-key` run, each its own job.
- **A pod is kept whenever its task goes on,** whatever its next node runs on: `apply`'s `continues` says only that the task is ready, routing or in a stage (`goesOn`, `src/steps/apply.ts`), and `release-pod` then keeps the pod (`src/steps/keys.ts`). A next node on a pod of other settings drops the keep lease when its `open-key` sweeps; one on OpenRouter, or a next run that never opens a key, leaves it for its 15 minutes.
- **A keep lease ends as soon as the next run joins the pod:** the 15 minutes are a ceiling, reached only when no run comes.
- **The registry keeps no lease's start,** only `until`; the ledger keeps a run's `closedAt` and its pod, and the events keep `pod-joined` with its time, so the gap between two runs on a pod can be paired after the fact.
- **A pod's gateway is part of its settings' hash,** so a changed gateway only serves the clients of its own commit; older pods keep their behaviour ([upgrading](../installation/upgrading.md#a-spent-pod-waits-for-its-close)).

Related plans: [keeping a spent pod for its close](2026-10-15-keep-a-spent-pod-for-its-close.md), [keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).

## Decisions

1. **What sends the sign of life.**
   - (a) **A timer in Codeman's `agent` step,** from the run's first request to the step's end, sessions, hooks and wrap-up included; each agent of a team for its own run.
   - (b) **The `Watch`'s reads,** which exist already, but only during sessions: a long `after` hook would look dead.
   - **Recommendation:** (a).
   - **Answer (2026-12-12):** (a).
2. **How it reaches the gateway.**
   - (a) **`GET /run` counts as a sign of life:** no new route; the timer reads the spend it already serves.
   - (b) **A new route,** such as `POST /run/alive`, with the run's token: explicit, but one more route to document and keep.
   - **Recommendation:** (a), every 60 seconds; the `Watch`'s reads count too.
   - **Answer (2026-12-12):** (a), every 60 seconds.
3. **When a run without signs is stopped.**
   - Only a run whose `open-key` asked for it (a field of `POST /admin/run`), so older clients keep the 30 minutes.
   - Such a run is stopped as `runIdleMs` stops one (`503 run_stopped`) after **5 minutes** without a sign, counted from its start until the first: this also covers the `open-key` that died before its `handle`.
   - The 30 minutes without a request stay for runs that did not ask.
   - **Recommendation:** 5 minutes, five missed signs, which a network blip does not reach.
   - **Answer (2026-12-12):** 5 minutes, opt-in.
4. **The pod's wait after a run stopped that way.** Today 15 minutes from the stop, for the `close-key` that ends it and reads its usage. A run stopped for its silence has likely lost its job, but a `close-key` may still come, since it runs on `always()`.
   - (a) **5 minutes** when every run the pod served was stopped for its silence; 15 otherwise.
   - (b) **15 minutes as now.**
   - **Recommendation:** (a).
   - **Answer (2026-12-12):** (a).
5. **The wait between two runs of a task** (the keep lease and the gateway's wait, 15 minutes).
   - (a) **Measure first:** `open-key` logs how long the pod waited since the run that kept it closed, and the keep lease records its start (an additive field of the registry's lease); then shorten the 15 minutes from the measures.
   - (b) **Renew the keep through the leg:** each job between `close-key` and the next `open-key` renews it, so it can be short, such as 5 minutes; more calls to the registry and the gateway, in jobs that hold neither today.
   - (c) **Shorten it now,** to 5 or 10 minutes, without data: a slow runner queue would lose the pod, and the next node would create another.
   - (d) **Keep the pod only for a next node that can use it,** besides (a): when the task goes on, `release-pod` keeps the pod only if one of the next node's profiles has the pod's settings key; otherwise it releases the pod as for a task that does not go on (handing it over to the pool's ready tasks, or terminating it). The next node is known once `apply` wrote the task's state. The cases no job can foresee (a budget refusal, `max-runs`, a `start` that admits no seat, a failed or cancelled run) stay under the 15-minute ceiling.
   - **Recommendation:** (d), raised on 2026-12-12 after the maintainer asked whether the next run could be foreseen.
   - **Answer (2026-12-12):** (d), with (a)'s measures.

## Steps

1. **The sign of life** (decisions 1 and 2): Codeman's `agent` step reads `GET /run` every 60 seconds for its run from its first request to its end, each team agent for its own; a failed read is logged once and retried. Done when unit tests cover the timer across sessions, hooks and wrap-up, and its stop.
2. **The gateway's stop** (decision 3): `POST /admin/run` takes `alive: true`; the gateway records each `GET /run` of such a run and stops it after 5 minutes without one; `open-key` sends the field. Done when unit tests cover a run that signs, one that stops signing, one that never signed, and one that did not ask.
3. **The shorter wait** (decision 4), if (a). Done when unit tests cover both waits.
4. **The measure between runs** (decision 5), if (a) or (d): the keep lease's start and `open-key`'s line. Done when unit tests cover the line and the registry's field.
5. **Keep only for a next node that can use the pod** (decision 5), if (d): `release-pod` compares the next node's profiles' settings keys with the kept pod's, the agent's and each tool's. Done when unit tests cover a next node on the same key, on another key, on OpenRouter, and a task that does not go on.
6. **Docs:** [timers](../inference/pods.md#timers), [self-termination](../inference/pods.md#self-termination), [self-hosted](../inference/self-hosted.md)'s routes, and [keeping](../inference/pods.md#keeping), and [upgrading](../installation/upgrading.md). Done when they say what changed.

## Out of scope

- Serverless, whose workers Runpod scales down itself.
- Changing the keep lease's 15 minutes before decision 5's measures.
- A forced cancel's `close-key`: the pod's own stop covers it.
