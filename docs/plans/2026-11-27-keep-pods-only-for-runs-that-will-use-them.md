---
status: pending
created_at: 2026-11-27T15:35:00-03:00
updated_at: 2026-11-27T17:10:00-03:00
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

## Steps

1. **Read the board from the key jobs.** `close-key` and `release-pod` already read the registry and the ledger. Add a read of the pool's board for the ready tasks of a key, with tests in `src/board.test.ts`. Done when they pass.
2. **Hand over at release.** Following decision 1: a pool keep lease in `src/inference/selfhosted.ts` and the registry's documents, the dispatch, and tests in `src/inference/selfhosted.test.ts` and `src/steps/keys.test.ts`. Done when they pass.
3. **Warm pods first.** Following decision 2: `byPreference` and `formBatches` in `src/batches.ts` take a key's live seats into account, and the setting is added. Tests in `src/batches.test.ts` and `src/settings.test.ts`. Done when they pass.
4. **Worth keeping.** Following decision 3, with tests in `src/steps/keys.test.ts`. Done when they pass.
5. **Expired seats.** Following decision 4, with tests in `src/batches.test.ts` or `src/steps/select.ts`'s tests. Done when they pass.
6. **Logs.** Each choice says why: "Handed pod … to …#… of …", "Joined the warm pod … of profile `…` rather than creating one for `…`", and "Did not keep pod …: the next run cannot start before …". Done when tested.
7. **Docs.** `docs/inference/pods.md` (keeping, leases), `docs/runs/batches.md`, `docs/settings/profiles.md` (fallback) and `docs/budget/spend.md` (untracked time). Done when `npm run check` passes.
8. **Check on real pods.** The responsible person runs three tasks on two profiles. Done when no pod is terminated while a task of its key is ready, and no kept pod waits while its task's run creates another.

## Out of scope

- Changing when a run starts: see the [plan for starting a task's next run when it finishes](2026-11-27-start-a-tasks-next-run-when-it-finishes.md).
- What a Salad pod's time costs: see the [plan for counting Salad pods as Salad bills them](2026-11-27-count-salad-pods-as-salad-bills-them.md).
- Changing the 15-minute keep lease or the pods' self-termination.
