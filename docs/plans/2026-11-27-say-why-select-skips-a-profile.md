---
status: completed
created_at: 2026-11-27T16:15:00-03:00
updated_at: 2026-11-27T19:05:00-03:00
commit: 7cffbde
---

# Say why `select` skips a profile

## Goal

When `select` serves a task with a profile other than the first one that could serve it, its log says why it passed over each one before: busy instances, a provider set aside, too few ready tasks, or the run's or repository's limits.

## Context

- **Fallback.** A task tries its offers by its profiles' order, then from the largest count down (`byPreference` in `src/batches.ts`). The first offer that its batch can complete, with free seats, wins ([fallback](../settings/profiles.md#fallback)).
- **What the log says today.**
  - When a batch forms: "Formed batch …: 1 task(s) for profile `runpod-ollama`, …", and "Profile `runpod-ollama` applies to this run."
  - When a task waits: why its preferred profile cannot serve it, and how many others cannot either (`wait` in `src/steps/select.ts`).
  - Nothing says why a formed batch skipped the profiles before its own.
- **What `formBatches` knows.** For each offer it tries, it knows the ready tasks, the free seats (`seats`), whether the key is set aside (`unavailable`), and the run's and the other repositories' places. It drops that when it moves to the next offer.

### What the live test showed (2026-11-26)

The settings listed `salad-vllm`, `salad-ollama`, `runpod-vllm` and `runpod-ollama`, each with `concurrency: 1`.

1. At 19:25 UTC, the second repository's run served its only task with `runpod-ollama`, the last profile.
2. The two Salad profiles were busy with the first repository's tasks.
3. Nothing says why `runpod-vllm` was skipped, and it served no run in the whole test. It may have been set aside after an earlier `profile-unavailable`, but the logs cannot tell.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **Where it is said.**
   - (a) In `select`'s log only, one line per skipped profile, under the batch's line.
   - (b) Also on the task's panel.

   **Recommendation: (a).** The panel says what the task waits for; which profile served it is already in the run comment. **Answer (2026-11-27): as recommended.**
2. **Which reasons.** Recommendation: every reason `formBatches` checks, each with its figures. **Answer (2026-11-27): as recommended.**

   | Reason | Example |
   | --- | --- |
   | No free seat | "profile `salad-vllm`: its 1 instance(s) are busy (`concurrency`)." |
   | Set aside | "profile `runpod-vllm`: its provider had no room for a pod, set aside until 19:40 UTC." |
   | Too few ready tasks | "profile `x`, 3 tasks: 1 is ready." |
   | The run's places | "profile `x`: this run has no place left (`max-tasks`)." |
   | Another repository's limit | "profile `x`: `owner/name` takes no more tasks in this batch." |
   | Stage not served | Not logged: such an offer does not exist for the task. |

## Steps

1. **Record the reasons.** Failing tests in `src/batches.test.ts`: `formBatches` returns, for each formed batch, the offers of its first task that it tried before the winning one, each with its reason. Then the code. Done when the tests pass.
   - **Done on 2026-11-27,** in `9e770f8`. `FormedBatch.skipped`, absent when empty, holds one entry per profile (or the top level) tried before the batch's own, in the order tried. Decided: a profile tried at several counts gives the reason at its smallest count, the one closest to serving the task; larger counts of the batch's own profile are left out, as a smaller batch is not a fallback. When a count has both too few ready tasks and too few seats, "too few ready" is given. "Busy" also carries the free seats, so a batch short of seats but not of all of them says so. Local offers that another repository's task cannot take are not logged: such an offer never reaches `formBatches`.
2. **Log them.** `select` logs one line per skipped offer, after "Formed batch …", with the profile's name, or "the top-level settings". Test in the steps' tests. Done when it passes.
   - **Done on 2026-11-27,** in `9e770f8`. The lines also follow batches not on a pod, which have no "Formed batch" line, and name the task as `owner/name#n`: "acme/app#4 skipped profile `salad` at 1 task(s): its 1 instance(s) are busy (`concurrency`)." The other repository's limit reads "`owner/name` may take 0 more task(s) in batches now", since the limit is per formation, not per batch. Tested in `src/steps/flow.test.ts`: the two fallback tests and one test per reason's wording.
3. **Docs.** `docs/settings/profiles.md` (fallback) and `docs/runs/batches.md` (forming batches), with an example of the lines. Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `9e770f8`. `npm run check` passes but for the known `src/gateway/bootstrap.test.ts` failure on macOS (PATH lacks bash); `npm run build` ran separately. No end-to-end scenario asserts `select`'s log, and scenarios cannot check log lines, so none changed.

## Out of scope

- Changing which profile serves a task: see decision 2 of the [plan for keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).
- Reservations that other repositories' batches made: they already say which batch they come from.
