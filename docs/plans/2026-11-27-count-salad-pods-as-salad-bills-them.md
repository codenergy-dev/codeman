---
status: completed
created_at: 2026-11-27T15:20:00-03:00
updated_at: 2026-11-27T20:55:00-03:00
commit: 7cffbde
---

# Count Salad pods as Salad bills them

## Goal

What Codeman counts for a Salad pod, in a run's budget, a task's spend and the organization's month, follows the time Salad bills. Salad bills from the instance's start of `running` to its stop, not from the group's creation to its deletion.

## Context

- **How Salad bills.** Per second while an instance is `running`. Allocation, the image's download and the container's start are not billed, and billing stops when the instance stops ([pricing](../web/salad/saladcloud-pricing.md), [how SaladCloud works](../web/salad/salad-container-engine-overview-how-saladcloud-works.md)). Salad has no billing API, so Codeman estimates ([spend](../budget/spend.md#the-months)).
- **The start, today.** A run's cost counts from the instance's start of `running` (`billedSince` in `src/inference/salad.ts`) once the pod serves. But "while the run is open, its budget and its gateway's limit count from the group's creation", so an open run never counts less than Salad bills. That was answered on 2026-11-24 ([spend](../budget/spend.md#the-months)).
- **The end, today.** A Salad pod ends itself after 15 idle minutes: its gateway exits, which stops the container, and its group never restarts it ([self-termination](../inference/pods.md#self-termination)). The group stays until a key job deletes it: the job that ends the pod, or the next `open-key`'s [sweep](../inference/pods.md#sweeping-orphans). The sweep then records the pod's life from the registry's creation time to the moment of the sweep (`terminatePod` in `src/inference/selfhosted.ts`). `#nodes.billed(id)` in the Salad host already knows when billing stopped (`to`), but nothing uses it there.
- **The docs promise otherwise.** "A Salad pod that ended itself counts only what its runs counted" ([untracked time](../budget/spend.md#untracked-time)). A pod that ended itself but whose group a sweep deleted counts its whole life, up to the sweep.

### What the live test showed (2026-11-26)

| Pod | What Codeman recorded | What Salad billed, by its rules | Difference |
| --- | --- | --- | --- |
| A Salad Ollama pod, created 19:20 UTC | Life of US$ 0.50, from creation at 19:20 to the sweep at 20:10. Its task counted US$ 0.16 and the organization US$ 0.35 | About US$ 0.23: `running` from about 19:28 to the self-termination at about 19:51 | About US$ 0.27 more, all in the organization's month |
| The second Salad Ollama pod | Life of US$ 0.91, up to the sweep 19 minutes after its self-termination; the organization counted US$ 0.33 | About US$ 0.19 less | Of the same kind |
| A Salad vLLM pod whose run spent its budget | Its task counted US$ 0.67, the run's whole limit, while the pod's life cost US$ 0.54 | The run's limit counted the 14 minutes of allocation and download, which Salad does not bill | The run's gateway stopped it about 14 minutes early. Its task was blocked with its budget spent |

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **The gateway's limit once the billed start is known.**
   - (a) When the pod serves and Salad tells its instance's start of `running`, the gateway counts the run's limit from then on, crediting the unbilled minutes back. When Salad later tells another time, as after a move to another node, the run counts from the group's creation again, as today.
   - (b) Keep counting from the group's creation while the run is open (2026-11-24's answer).

   **Recommendation: (a).** An open run still never counts less than Salad bills, since the credit is taken back when the time is not certain. A slow start no longer eats the agent's budget. **Answer (2026-11-27): as recommended.**

   **How (2026-11-27, at implementation).** A gateway keeps a run's start for the run's whole life, and the billed start changes only when Salad starts another instance, whose container runs another gateway that knows none of the runs. So:
   - `open-key` gives the gateway the billed start as the run's `start` in `POST /admin/run`. The route takes no new field, so a pod whose gateway is older counts the same way.
   - `close-key` takes the credit back when Salad then tells another time, or none: an unshared run counts from the group's creation, as it already did; a shared run adds the credited minutes back to the gateway's figure, up to its limit.
   - A run that waited for the pod's start counts from the billed start too, like its creator. Otherwise, in the pod's split, it would pay alone for the minutes Salad does not bill.
2. **The end of a pod that ended itself.**
   - (a) Its life ends at the instance's stop, from the instance's state and `update_time` ([get an instance](../web/salad/get-container-group-instance.md)) or the known `to`, and only when that is unknown at the sweep.
   - (b) As the docs say: it counts only what its runs counted.

   **Recommendation: (a).** It is closer to the bill, including the kept minutes that are real. **Answer (2026-11-27): as recommended.**

   **Note (2026-11-27, at implementation).** This sets the life's end only. A sweep's job never saw the instance run, and once the instance stopped Salad no longer tells when it began running, so a swept pod's life still starts at the group's creation. Recording the billed start on the pod's document would close that gap, but it changes the registry's schema, which this plan does not decide: it is left as a question for the responsible person (see step 6).
3. **A run that joins a pod.** It counts from the group's creation today, even when the pod has served for an hour. Options: (a) from when it joined, as on Runpod; (b) as today. **Recommendation: (a),** if step 1 confirms that the code does what the docs say. **Answer (2026-11-27): as recommended.**

   **Check (2026-11-27, at implementation).** The code does not do what the docs say: it already counts a run that joins a serving pod from when it joined. `#attach` in `src/inference/selfhosted.ts` gives it `start: now`, both in its handle and in the gateway, and `close-key` counts its cost from that start. Only two things count from the group's creation:
   - a run that waited for the pod's start, which shares the pod from its start, as designed;
   - the task's pod cost (`podCosts`) and the pod's life as such a run knows them, since only the creating run read the billed start.

   So step 4 corrects the docs, pins the behavior with tests, and has every run read the billed start, so that the task's pod cost and the pod's life count from it too.

## Steps

1. **Confirm the figures.** Read the three pods' documents and runs in the ledger (`pools/{pool}/pods`, the runs of both organizations), and compare them with the Salad portal's usage for 2026-11-26. Done when this plan's table holds the ledger's figures and the portal's.
   - **Left to the responsible person,** who has the ledger's and the portal's access. From the code, the changes explain the table: the first Ollama pod's life would end at its stop, about 19:51, not at the sweep at 20:10, so it would count 31 minutes, about US$ 0.31, instead of US$ 0.50; the second pod's life would be about US$ 0.19 less, the 19 minutes after its stop; the vLLM run's limit would count from its instance's start of `running`, so its gateway would not stop it 14 minutes early.
2. **Billed start for the open run.** Following decision 1: failing tests in `src/gateway/gateway.test.ts` and `src/inference/selfhosted.test.ts` for a run whose limit counts from the billed start, and for one whose billed start then changes. Then the code: the creating run, and a run that waited for the pod's start, tell the gateway the billed start once the pod serves. Since the gateway never changes a run's start (decision 1's note), a changed billed start is a `selfhosted.test.ts` case, where `close-key` takes the credit back. Done when the tests pass.
   - **Done on 2026-11-27,** in `4b6ec7a`. `#attach` sends `start: max(start, billedFrom)` in `POST /admin/run`, and logs "The provider began billing pod … minutes after its creation: the run counts from then." The gateway needed no change, so `dist/gateway.js` and the pods' settings key stay the same, and a pod whose gateway is older takes the later start too. Its new test pins that a run counts its limit, its deadline and what `GET /run` reports from the start it is given, so the agent job's watch and `budget-reserve` follow the corrected cost.
   - `close` adds the credited minutes back when Salad tells another time, or none: an unshared run already counted from `start`; a shared run adds them to the gateway's figure, up to its limit, and to the task's count of the pod, and `close` logs it. A shared run whose gateway did not answer counts from the billed start while Salad tells the same.
3. **Billed end.** Following decision 2: failing tests in `src/inference/salad.test.ts` and `src/inference/selfhosted.test.ts` for a pod that stopped itself and was deleted later. Then `terminatePod` and the sweep take the end from the host. Done when the tests pass.
   - **Done on 2026-11-27,** in `4b6ec7a`. `PodHost.billedUntil` is new, and only Salad has it: from one read of the group's instances, a `stopping` instance's `update_time`, else the end this process saw (`stoppedAt` in `src/inference/salad.ts`); undefined while an instance is placed or runs, or when neither tells. `terminatePod` reads it before the deletion on every path (the sweep, `close`, `release-pod`, a pod that never served), and ends the life there when it falls within it, logging "It had stopped at …".
   - The life's start is unchanged where the job does not know the billed start: at a sweep, and at a release after the pod stopped, since Salad then no longer tells when it began running (decision 2's note).
4. **Joining runs.** Following decision 3, with tests. Done when they pass.
   - **Done on 2026-11-27,** in `4b6ec7a`, as decision 3's check says: the code already counted a run that joins a serving pod from when it joined, and a test now pins it on a cloud that bills while a pod runs. Every run now reads the billed start, not only the creating one, so a joining run's task counts its pod, and the pod's life, from it too.
5. **Docs.** `docs/budget/spend.md` (the months, untracked time), `docs/inference/pods.md` (self-termination, sweeping orphans), and the plan for Salad pods' decision 5, as answered again here. Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `4b6ec7a`. Also `docs/inference/self-hosted.md` (the budget cut-off), `docs/development/e2e/fakes.md` (the fake Salad lists no instances), `docs/installation/upgrading.md`, and the spend table's note on Salad runs, in English and Portuguese. `npm run check` passes but for the known failure on macOS of `src/gateway/bootstrap.test.ts` ("without curl or wget, python3 downloads and checks"), and `npm run build` passes.
   - No e2e scenario changes: the fake Salad lists no instances, so its pods count from their creation to their deletion as before. A scenario for the credited start would need instances with times in the fake, and a start long enough to show in the ledger, which the fake's few seconds of launch do not give; the unit tests cover it.
6. **Check on real pods.** The responsible person compares a day of Salad usage with the ledger. Done when they differ by less than 5%.
   - **Left to the responsible person.** To check on the next live test:
     - Whether Salad still lists a stopped instance, `stopping` with its `update_time`, minutes after its gateway exited. If it lists none, the life of a pod that a sweep deletes still ends at the deletion. The group's `current_state.finish_time` might then tell the stop, but its documentation says "finished or is expected to finish", so this plan does not use it.
     - A pod that a sweep deletes still counts the minutes before its instance ran: about US$ 0.08 of the first Ollama pod's US$ 0.31. So a day's ledger may stay more than 5% above the portal until the billed start is recorded on the pod's document, a change to the registry's schema that needs its own decision (decision 2's note).

## Out of scope

- Keeping pods for less time, or handing them to other tasks: see the [plan for keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).
- Runpod, whose billing Codeman already reads and reconciles.
- A billing API for Salad, which does not exist.
