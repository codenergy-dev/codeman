---
status: pending
created_at: 2026-11-27T15:20:00-03:00
updated_at: 2026-11-27T17:10:00-03:00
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
2. **The end of a pod that ended itself.**
   - (a) Its life ends at the instance's stop, from the instance's state and `update_time` ([get an instance](../web/salad/get-container-group-instance.md)) or the known `to`, and only when that is unknown at the sweep.
   - (b) As the docs say: it counts only what its runs counted.

   **Recommendation: (a).** It is closer to the bill, including the kept minutes that are real. **Answer (2026-11-27): as recommended.**
3. **A run that joins a pod.** It counts from the group's creation today, even when the pod has served for an hour. Options: (a) from when it joined, as on Runpod; (b) as today. **Recommendation: (a),** if step 1 confirms that the code does what the docs say. **Answer (2026-11-27): as recommended.**

## Steps

1. **Confirm the figures.** Read the three pods' documents and runs in the ledger (`pools/{pool}/pods`, the runs of both organizations), and compare them with the Salad portal's usage for 2026-11-26. Done when this plan's table holds the ledger's figures and the portal's.
2. **Billed start for the open run.** Following decision 1: failing tests in `src/gateway/gateway.test.ts` and `src/inference/selfhosted.test.ts` for a run whose limit counts from the billed start, and for one whose billed start then changes. Then the code: the creating run tells the gateway the billed start once the pod serves. Done when the tests pass.
3. **Billed end.** Following decision 2: failing tests in `src/inference/salad.test.ts` and `src/inference/selfhosted.test.ts` for a pod that stopped itself and was deleted later. Then `terminatePod` and the sweep take the end from the host. Done when the tests pass.
4. **Joining runs.** Following decision 3, with tests. Done when they pass.
5. **Docs.** `docs/budget/spend.md` (the months, untracked time), `docs/inference/pods.md` (self-termination, sweeping orphans), and the plan for Salad pods' decision 5, as answered again here. Done when `npm run check` passes.
6. **Check on real pods.** The responsible person compares a day of Salad usage with the ledger. Done when they differ by less than 5%.

## Out of scope

- Keeping pods for less time, or handing them to other tasks: see the [plan for keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).
- Runpod, whose billing Codeman already reads and reconciles.
- A billing API for Salad, which does not exist.
