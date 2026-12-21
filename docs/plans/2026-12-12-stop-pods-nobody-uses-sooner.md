---
status: completed
created_at: 2026-12-12T12:31:32-03:00
updated_at: 2026-12-21T21:55:00-03:00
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
6. **Where `release-pod` reads the next node's settings keys** (step 5), raised on 2026-12-21 at implementation. `release-pod` gets only the next node's name (`next`) and its own run's choice. The next node's settings keys are its offers' batch keys ([batches](../runs/batches.md)), per profile: `servedCounts` over the task's settings layers, after the kinds of its profiles' models are read (`withStageKinds`, which may read Hugging Face or Ollama's registry), at the team's count for a team node. Only the jobs that hold the node's task file have those layers.
   - (a) **`apply` computes them** when the task goes on, for each count of the next node: the agent's key and its tools' pods' keys; and outputs them (`next-keys`), which `stage.yml` and `team.yml` pass to `release-pod` as a new input. None, as when the next node is unknown or its kinds cannot be read, keeps the pod as now.
   - (b) **`release-pod` computes them** from the node's task file, which its job would download, with the same reads of the kinds.
   - **And a pod released while the leg goes on in this run:** `release-pod` then outputs `goes-on: true`, and `next-run` does not start, so the takers of a hand-over wait for their own next `select`. (i) Let `next-run` start also when `handed-over` is true (its `if` in `stage.yml` and `team.yml`); (ii) hand nothing over while the leg goes on: drop the task's keep lease only, which terminates the pod when no other task holds it.
   - **Recommendation:** (a) and (i). Both change Codeman's workflows (an output, an input, a condition): no permission or secret.
   - **Answer (2026-12-21):** (a) and (i).
7. **The first sign's window** (decision 3), raised on 2026-12-21 at implementation. Between `open-key`'s `POST /admin/run` and the `agent` step's first sign come `open-key`'s wait for its tools' pods (a cold one may take its whole start limit, 25 minutes, after the agent's run started), the `agent` job's wait for a runner, its checkouts, `check-runner`, and the repository's `setup` action, which may install toolchains for minutes. A run counted 5 minutes from its start until its first sign would be stopped before its agent starts.
   - (a) **Until the first sign, the 30 minutes without a request**, then 5 minutes between signs. An `open-key` that died before its handle keeps today's bound.
   - (b) **5 minutes, as answered**, with `open-key` signing while it waits for its tools' pods; the `agent` job's own steps before Codeman's still count.
   - (c) **A first-sign window of its own**, such as 15 minutes.
   - **Recommendation:** (a).
   - **Answer (2026-12-21):** (a).

## Steps

1. **The sign of life** (decisions 1 and 2): Codeman's `agent` step reads `GET /run` every 60 seconds for its run from its first request to its end, each team agent for its own; a failed read is logged once and retried. Done when unit tests cover the timer across sessions, hooks and wrap-up, and its stop. **Done** (this commit): `LifeSigns` and `ALIVE_MS` in `src/watch.ts`, started at the first moment of the `agent` step (`podRuns` in `src/steps/agent.ts`) and of a team's (`src/steps/team-agent.ts`, each agent's runs), before the harness's install, the attachments and the hooks, and stopped in a `finally` at the step's end. It signs a run whose handle is a pod run's, and each of its tools' pods' runs: `open-key` opens those as pod runs of the same job, so they would otherwise be stopped too. A failed read is logged once per run; a gateway that answers `404` is read no more. [Signs of life](../inference/pods.md#signs-of-life), [the watch](../runs/agent.md#the-watch).
2. **The gateway's stop** (decision 3): `POST /admin/run` takes `alive: true`; the gateway records each `GET /run` of such a run and stops it after 5 minutes without one; `open-key` sends the field. Done when unit tests cover a run that signs, one that stops signing, one that never signed, and one that did not ask. **Done** (this commit): `RunRequest.alive`, which `open-key` sets and `PodInference` sends as `alive: true`; a run opened without an agent job, as the live pod check's, asks none. `runSettings` takes a boolean; the gateway records `lastSign` on each `GET /run` of an active `alive` run, without moving `lastActivity`, and `expireRuns(runIdleMs, aliveIdleMs)` stops it as `run_stopped` `ALIVE_IDLE_MS` (`src/gateway/pod.ts`) after its last sign; before its first, it has `runIdleMs` without a request, as any run (decision 7). [Routes](../inference/self-hosted.md#routes), [timers](../inference/pods.md#timers).
3. **The shorter wait** (decision 4), if (a). Done when unit tests cover both waits. **Done** (this commit): `Gateway.silent` and `PodState.silent`; `expiry` waits `SILENT_IDLE_MS` instead of `keptIdleMs`. Within the plan: the shorter wait holds while a run stopped for its silence waits for its `close-key` and no task keeps the pod; a `close-key` that comes and keeps it gives the task's next run the 15 minutes. [Self-termination](../inference/pods.md#self-termination).
4. **The measure between runs** (decision 5), if (a) or (d): the keep lease's start and `open-key`'s line. Done when unit tests cover the line and the registry's field. **Done** (this commit): `Lease.from`, optional, written for a keep lease and a pool keep lease and read back when present; a join's claim returns `kept`, the keep lease it replaced: the task's own, else the pool's; `open-key` logs `waitedLine`, such as `Pod pod1 waited 2.0 minutes for this run since the task's run that kept it closed.` A lease without `from`, from an older version, gives no line. [Leases](../inference/pods.md#leases), [data layout](../backend/data-layout.md).
5. **Keep only for a next node that can use the pod** (decision 5), if (d): `release-pod` compares the next node's profiles' settings keys with the kept pod's, the agent's and each tool's. Done when unit tests cover a next node on the same key, on another key, on OpenRouter, and a task that does not go on. **Done** (this commit), with decision 6 (a) and (i): `apply` and `team-apply` output `next-keys` when the task goes on to a node they name (`nextNodeKeys` in `src/steps/apply.ts`), after `withStageKinds`: at each count that serves each of the node's agents, the profile's key when a pod serves it, and its unshared tools' pods' keys; a team's merge agent and members at the team's count. `stage.yml` and `team.yml` pass it to `release-pod`, whose `keptForNext` keeps a kept pod, the agent's or a tool's, only when its key is among them; no `next-keys`, unreadable ones, or a pod whose key the choice lacks keep it, as before. `next-run` starts on `handed-over` even when `goes-on` is true. Choices within the plan: planning and routing get no tools, so their tools' keys are not counted; when the kinds or the settings cannot be read, `apply` logs why and outputs no `next-keys`; while the leg goes on in this run, `release-pod` releases the pods its next node cannot use, and a release that fails there warns instead of failing the job, which would skip the next node; `team-release` releases each member's pods the same way, and a member's hand-over also sets the team's `handed-over`. Unit tests: `src/steps/keys.test.ts` (same key, another key, OpenRouter's empty list, a task that does not go on, no `next-keys`, a tool's pod, and a hand-over while the leg goes on), `src/steps/apply.test.ts` (`nextNodeKeys`), `src/steps/team.test.ts` and `src/steps/flow.test.ts` (`next-keys` from both applies), `src/templates.test.ts` (the wiring and `next-run`'s `if`). [Keeping](../inference/pods.md#keeping), [handing a pod over](../runs/batches.md#handing-a-pod-over), [the next run](../runs/runs-and-jobs.md#the-next-run).
6. **Docs:** [timers](../inference/pods.md#timers), [self-termination](../inference/pods.md#self-termination), [self-hosted](../inference/self-hosted.md)'s routes, and [keeping](../inference/pods.md#keeping), and [upgrading](../installation/upgrading.md). Done when they say what changed. **Done for steps 1 to 4** (this commit): [signs of life](../inference/pods.md#signs-of-life), [timers](../inference/pods.md#timers), [self-termination](../inference/pods.md#self-termination), [leases](../inference/pods.md#leases), [routes](../inference/self-hosted.md#routes) and [the budget cut-off](../inference/self-hosted.md#the-budget-cut-off), [the watch](../runs/agent.md#the-watch), [the run token](../security/secrets.md#the-runs-task-key-or-run-token), [data layout](../backend/data-layout.md), and [upgrading](../installation/upgrading.md#pods-stop-sooner-once-nobody-uses-them). **Done for step 5** (this commit): [keeping](../inference/pods.md#keeping), [handing a pod over](../runs/batches.md#handing-a-pod-over), [the next run](../runs/runs-and-jobs.md#the-next-run) and its jobs' table and artifacts' table, and two rows in [upgrading](../installation/upgrading.md#pods-stop-sooner-once-nobody-uses-them).

## Out of scope

- Serverless, whose workers Runpod scales down itself.
- Changing the keep lease's 15 minutes before decision 5's measures.
- A forced cancel's `close-key`: the pod's own stop covers it.
