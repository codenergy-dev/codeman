---
status: completed
created_at: 2026-11-27T15:35:00-03:00
updated_at: 2026-11-28T15:10:00-03:00
commit: 7cffbde
---

# Keep pods only for runs that will use them

## Goal

A pod that has served a run is kept only when a run is likely to use it soon. It goes to whichever ready task of the pool can use it, and is terminated at once when none can. Pods are no longer terminated seconds before an identical one is created, nor kept idle while the next run starts a cold pod elsewhere.

## Context

- **Keeping today.** `close-key` turns the run's lease into a keep lease of 15 minutes when the task goes on (`pod-reuse: task`, the default). `release-pod` ends it when `apply` says the task does not go on, and terminates the pod when no other lease holds it ([leases](../inference/pods.md#leases)). Neither job looks at the pool's other ready tasks.
- **A kept pod serves any task on its settings** ([keeping](../inference/pods.md#keeping)). Its seats count in `select` (`seats` in `src/steps/select.ts`).
- **`select` follows the profiles' order** ([fallback](../settings/profiles.md#fallback)). It takes the first profile with free seats, whether that means joining a live pod or creating a new one (`formBatches` in `src/batches.ts`). A warm pod of a later profile does not count as an advantage.
- **The next run starts when the slowest task of the run ends** ([which tasks a run takes](../runs/runs-and-jobs.md#which-tasks-a-run-takes)). So a keep lease of 15 minutes often expires before the task's next run can start. Starting each task's next run on its own is the subject of the [plan for starting a task's next run when it finishes](2026-11-27-start-a-tasks-next-run-when-it-finishes.md).
- **What a cold pod costs.** On Salad, 6 to 7 minutes for Ollama and 21 to 22 minutes for vLLM in the live test; on Runpod, 1.6 minutes for Ollama. That time is paid for and delays the task.

### What the live test showed (2026-11-26)

1. **Terminated 27 seconds before an identical pod was created.**
   - At 20:28:26 UTC, `release-pod` of a blocked task terminated a Salad vLLM pod: "the task does not go on to another run now, and no other task uses or keeps it."
   - At 20:28:53, the next run's `select` formed a batch for the same profile, for another task of the same repository.
   - Its `open-key` created a new pod, which served after 21.7 minutes.
2. **Kept idle while a cold pod started.**
   - At 20:09, a task's code run on a Runpod Ollama pod ended, and `close-key` kept the pod for the task's next run.
   - At 20:10, that next run's `select` chose the Salad Ollama profile, which comes first in the list, and created a pod there (5.8 minutes).
   - The Runpod pod, at US$ 1.39 per hour, waited 15 minutes for nothing.
3. **Kept for a run that could not start in time.**
   - At 19:36, a task's test run ended on a Salad Ollama pod, which was kept for its review.
   - The run's slowest task ended only at 20:28, so its next run started then.
   - The keep lease expired at 19:51, and the pod ended itself unused.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **Handing a pod over at release.** When `release-pod`, or `close-key` without a keep, would terminate a pod:
   - (a) It first reads the pool's board. When a ready task, of any repository of the pool, has an offer on the pod's key that its batch could take now, it keeps the pod for 15 minutes with a pool keep lease, owned by no task, and dispatches that task's repository if it has no active run.
   - (b) It terminates the pod, as today.

   **Recommendation: (a).** The pool keep lease's time counts as untracked time, in the organization's month, as a kept pod's time after its task's last close does today. **Answer (2026-11-27): as recommended.**
2. **A warm pod in `select`.** When a task's first profile would need a new pod, and a later profile of the same task has a live pod with a free seat:
   - (a) Prefer the live pod, always.
   - (b) Prefer it only when a profile says so, with a new profile key such as `prefer-warm: true`.
   - (c) Keep the strict order.

   **Recommendation: (a), with a pool setting to turn it off.** The profiles' order mostly says which is cheaper. A warm pod saves its start, which on Salad costs more than the price difference over a short run. A team whose order means quality turns it off. **Answer (2026-11-27): as recommended.**
3. **Whether a keep is worth it.** When `close-key` would keep a pod for its task's next run:
   - (a) It keeps it only when that run can start within the keep lease. It cannot when other tasks of the same workflow run are still running, by the ledger's open runs of the repository, unless decision 1 finds another taker.
   - (b) It always keeps it, as today.

   **Recommendation: (b) when the plan for starting a task's next run on its own is done, which makes the next run start at once; (a) otherwise.** This is a best-effort estimate, since an open run's end is not known. **Answer (2026-11-27): as recommended.** The [plan for starting a task's next run when it finishes](2026-11-27-start-a-tasks-next-run-when-it-finishes.md) is merged first, so this plan keeps (b): step 4 only checks that a kept pod's task now starts its next run at once.
4. **Seats on a pod whose leases all expired.** `select` counts them today, until a sweep ends the pod. Options: (a) leave them out; (b) as today. **Recommendation: (a).** **Answer (2026-11-27): as recommended.**

## Design

Written on 2026-11-28, before the code, from the decisions above. It records what the decisions left open; nothing here changes their scope.

### The hand-over

```mermaid
sequenceDiagram
  participant R as release-pod of task A
  participant P as Pod registry
  participant B as The pool's board
  participant N as next-run of task A
  participant S as select of A's repository
  participant D as dispatch
  R->>P: Read the pod: would A's leave end it?
  R->>B: The ready tasks that a batch on the pod's key would take now
  alt A batch forms on the key
    R->>P: Leave, with a pool keep lease of 15 minutes
    R-->>N: handed-over: true
    N->>S: Start codeman.yml of A's repository
    S->>S: Forms the batch: starts its own tasks, reserves the others'
    S->>D: Wakes the other repositories, as for any batch
  else
    R->>P: Leave; the pod ends
    R->>R: Terminate it
  end
```

- **Who hands over.** Only `release-pod`. `close-key` without a keep never would: it keeps no pod with `pod-reuse: run`, which says the pod ends with its runs, nor when the gateway did not answer, which abandons the pod.
- **When.** Only when the task's leave would end the pod: no other unexpired lease holds it, and it is `serving`. A pod another task holds stays anyway.
- **The takers.** The candidates `select` would read from the board: the tasks of the snapshots of the pool's members that agree, not held by an unexpired batch, and not claimed (a task that is claimed is not a taker: another run works on it). They form batches as in `select` (`formBatches`), with the key's seats as the registry gives them, this pod included, and the pool's warm-pod setting. The pod is handed over when a batch forms on its key.
- **The pool keep lease.** A keep lease whose holder is `pool`, not a task: it holds the pod for 15 minutes, takes no seat and no capacity, and the gateway gives its time to no task, since `release-pod` released the task on the gateway first. So that time is untracked, as a kept pod's after its task's last close. The first task that joins the pod drops it: the pod no longer waits for a taker.
- **Waking the takers.** `release-pod` outputs `handed-over: true`, and the task's `next-run`, which already has `actions: write` and no secret, starts the task's own repository's `codeman.yml`. Its `select` forms the batch: it starts its own repository's tasks, and reserves the other repositories' tasks, which its `dispatch` job wakes with the App's token, as for any batch. No job gets a new permission, token or secret: `release-pod` keeps only `id-token: write`.
- **What it does not see.** A task whose own jobs are still ending is claimed and not on the board: it is no taker. With each task's next run starting at once, a task that moved and ran on the pod keeps it itself.
- **The pool it reads.** The run's choice carries the pool with the members that agreed when its `select` ran; `release-pod` reads their snapshots only.
- **Trust.** The board is written by any member's run, as for reservations. A snapshot can at most keep a pod 15 minutes longer, at the pool's cost, and start one run of the releasing repository, whose `select` checks every task against GitHub. It chooses nothing that runs.

### Warm pods first

- **The setting.** `warm-pods`, in the organization's settings only (`CODEMAN_SETTINGS`), like `pool`: `first`, the default, or `in-order`, the profiles' strict order. A pool setting: each member's `select` reads its own organization's, and the run's choice carries it to `release-pod` for its hand-over.
- **How `formBatches` uses it.** A task takes the first offer that forms, as before. When that offer is on a pod and its key's live pods have fewer free seats than it takes, so that it would need a new pod, the task takes instead the first offer of a later profile that forms on its key's live seats alone. Offers of the same profile at a smaller count are not a later profile: a smaller batch is not a [fallback](../settings/profiles.md#fallback). `byPreference` keeps its order.
- **Live seats.** The free seats of the key's live pods, `serving` or being created, as `select` counts them already: joining a pod being created saves a start too.
- **Logs.** The profile passed over says why, as the other skips do: "acme/app#4 skipped profile `a` at 1 task(s): it would need a new pod, and profile `b` has a warm one." Then "acme/app#4 chose the warm pod p-1 of profile `b` rather than creating one for profile `a`.", with the IDs of the key's live pods with free seats. "Chose", not "Joined": `open-key` joins later.

### Expired seats

- The registry's `instances`, which `select` and the hand-over read, leaves out a live pod whose leases all expired: neither its seats nor the pod count. The next `open-key`'s sweep ends such a pod before it claims, so counting it as an instance would hold back a pod `open-key` would create.

### Worth keeping

- Decision 3 keeps (b): `close-key` always keeps the pod for its task when the task goes on. Step 4 only checks that the kept pod's task starts its next run at once. The log line "Did not keep pod …" of step 6 belongs to option (a), and is not written.

## Steps

1. **Read the board from the key jobs.** `close-key` and `release-pod` already read the registry and the ledger. Add a read of the pool's board for the ready tasks of a key, with tests in `src/board.test.ts`. Done when they pass.
   - **Done on 2026-11-28,** in `2bed350`. `takers` in `src/board.ts` reads the snapshots of the choice's pool, leaves out the tasks of unexpired batches and those claimed, and forms batches with `formBatches`, as `select` does; `podTakers` in `src/steps/keys.ts` gives it the registry's seats (`keySeats`, now shared with `select` in `src/batches.ts`). Tests in `src/board.test.ts` (the oldest task takes the freed seat; another key, no seat, a claim, an unexpired batch and members outside the pool take nothing; a warm pod draws a task).
2. **Hand over at release.** Following decision 1: a pool keep lease in `src/inference/selfhosted.ts` and the registry's documents, the dispatch, and tests in `src/inference/selfhosted.test.ts` and `src/steps/keys.test.ts`. Done when they pass.
   - **Done on 2026-11-28,** in `2bed350`, as the [hand-over](#the-hand-over) says. The pool keep lease is a `keep` lease of `POOL_HOLDER` (`pool`) in `src/inference/registry.ts`: `leave` takes `poolKeepUntil`, used only when the leave would end a serving pod, and a join drops it. `releasePod` in `src/inference/selfhosted.ts` asks its `takers` only when no other unexpired lease holds the pod, and warns and terminates as before when they cannot be read. The dispatch is `next-run`'s, on `release-pod`'s new `handed-over` output (template version 5 still). Tests in `src/inference/registry.test.ts`, `src/inference/selfhosted.test.ts`, `src/steps/keys.test.ts` and `src/templates.test.ts`.
3. **Warm pods first.** Following decision 2: `byPreference` and `formBatches` in `src/batches.ts` take a key's live seats into account, and the setting is added. Tests in `src/batches.test.ts` and `src/settings.test.ts`. Done when they pass.
   - **Done on 2026-11-28,** in `2bed350`, as [warm pods first](#warm-pods-first) says. `formBatches` takes `warm`, the free seats of a key's live pods; `byPreference` needed no change. The setting is `warm-pods` (`first` or `in-order`) in the organization's settings only, like `pool`, carried to `release-pod` in the choice as `warmPods`. Tests in `src/batches.test.ts`, `src/settings.test.ts`, `src/inference/index.test.ts` and `src/steps/flow.test.ts`.
4. **Worth keeping.** Following decision 3, with tests in `src/steps/keys.test.ts`. Done when they pass.
   - **Done on 2026-11-28,** in `2bed350`. Decision 3 keeps (b), so no code changed: `src/templates.test.ts` checks that `next-run` needs only its own task's `apply` and `release-pod`, and `src/steps/keys.test.ts` that `release-pod` leaves the pod kept when the task goes on.
5. **Expired seats.** Following decision 4, with tests in `src/batches.test.ts` or `src/steps/select.ts`'s tests. Done when they pass.
   - **Done on 2026-11-28,** in `2bed350`. `instances` in `src/inference/registry.ts` leaves out a live pod whose leases all expired, as a pod and as seats. Tests in `src/inference/registry.test.ts` and `src/steps/flow.test.ts`.
6. **Logs.** Each choice says why: "Handed pod … to …#… of …", "Joined the warm pod … of profile `…` rather than creating one for `…`", and "Did not keep pod …: the next run cannot start before …". Done when tested.
   - **Done on 2026-11-28,** in `2bed350`. `release-pod`: "Handed pod … to …#… of profile `…`: their batch takes it now. The pool keeps it for 15 minutes at most, a time no task counts." `select`: "… skipped profile `a` at 1 task(s): profile `b` has a warm pod with a free seat, which comes before a new pod (`warm-pods`)." then "… chose the warm pod … of profile `b` rather than creating one for profile `a`." ("chose": `open-key` joins later). No "Did not keep pod" line: decision 3 keeps (b). Tested in `src/inference/selfhosted.test.ts`, `src/steps/keys.test.ts` and `src/steps/flow.test.ts`.
7. **Docs.** `docs/inference/pods.md` (keeping, leases), `docs/runs/batches.md`, `docs/settings/profiles.md` (fallback) and `docs/budget/spend.md` (untracked time). Done when `npm run check` passes.
   - **Done on 2026-11-28,** in `2bed350`: the pages named, and `docs/runs/runs-and-jobs.md`, `docs/settings/reference.md`, `docs/installation/shared-settings.md`, `docs/installation/upgrading.md` (an entry of its own, within template version 5), `docs/backend/data-layout.md` and `docs/glossary.md`. `npm run check` passes but for the known failure on macOS of `src/gateway/bootstrap.test.ts` ("without curl or wget, python3 downloads and checks"); `npm run build` passes.
8. **Check on real pods.** The responsible person runs three tasks on two profiles. Done when no pod is terminated while a task of its key is ready, and no kept pod waits while its task's run creates another.
   - **Left to the responsible person.** The e2e scenarios are written, in `879f3cc`, not run: `parallel/concurrency-one-pod` (the live test's case, now one pod handed over), `pools/hand-over-to-another-repository`, `profiles/warm-pod-first`, `profiles/warm-pod-in-order` and `profiles/expired-seats-left-out`. `e2e/runtime/scenario/scenarios.test.ts` checks the last one's seeded batch key against its settings. To run them: `.github/workflows/e2e.yml` with `check: suite` and `selectors: parallel/concurrency-one-pod pools/hand-over-to-another-repository profiles/warm-pod-first profiles/warm-pod-in-order profiles/expired-seats-left-out profiles/fallback-busy parallel/two-batches-two-pods pools/two-organizations-batch pods/ollama-keep-and-release pods/ollama-release-after-decisions`, the others for regressions in the release and in `select`'s seats; or `selectors` empty for every scenario. `provider`, `gpu`, `pod-checks` and `community` apply only to the pod check, which this change does not need.

## Out of scope

- Changing when a run starts: see the [plan for starting a task's next run when it finishes](2026-11-27-start-a-tasks-next-run-when-it-finishes.md).
- What a Salad pod's time costs: see the [plan for counting Salad pods as Salad bills them](2026-11-27-count-salad-pods-as-salad-bills-them.md).
- Changing the 15-minute keep lease or the pods' self-termination.
