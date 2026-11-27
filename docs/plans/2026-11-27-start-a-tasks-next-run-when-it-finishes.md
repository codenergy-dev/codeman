---
status: pending
created_at: 2026-11-27T15:50:00-03:00
updated_at: 2026-11-27T17:10:00-03:00
commit: 7cffbde
---

# Start a task's next run when it finishes

## Goal

When a task's run ends and the task moved, its next run starts at once, instead of when the slowest task of the same workflow run ends. A task no longer waits for unrelated tasks, and a kept pod is still warm when its task comes back.

## Context

- **One run at a time.** `codeman.yml` has a workflow-level `concurrency` group, `codeman`, so only one run per repository is active, and no two runs work on the same task ([one run at a time](../runs/runs-and-jobs.md#one-run-at-a-time)).
- **The next run waits for every task.** `select` picks several tasks, and `codeman.yml` calls `codeman-task.yml` once per task, as a matrix. The `next-run` job `needs` the whole matrix, and the next run could not start earlier anyway, since the group is busy until the run ends ([the next run](../runs/runs-and-jobs.md#the-next-run)).
- **GitHub allows concurrency per job.** `jobs.<job_id>.concurrency` takes a group too, with at most one running and one pending job per group, or a queue of up to 100 with `queue: max` ([concurrency](../web/github/control-the-concurrency-of-workflows-and-jobs.md)).
- **Runs dispatched with `GITHUB_TOKEN` do start workflows** through `workflow_dispatch`, which `next-run` already uses.
- **What protects a task from two runs today is the group alone.** `select` reads every task's state from GitHub, and would pick a task again if another run were still working on it.

### What the live test showed (2026-11-26)

One run of a repository picked three tasks at 19:20 UTC:

| Task | Its jobs ended | It waited for the next run |
| --- | --- | --- |
| Plan | 19:23 | 65 minutes |
| Test stage, on a Salad Ollama pod | 19:36 | 52 minutes. Its pod, kept for its review, ended itself unused at about 19:51 |
| Review, on a Salad vLLM pod | 20:28 | — |

The next run started at 20:28. The test stage's review then needed a new pod, which took 21.7 minutes to serve.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **How a task's next run starts on its own.**
   - (a) **Job-level groups in the same workflows.** `codeman.yml` loses its workflow-level group. `select` gets a job-level group, `codeman-select`, so only one picks tasks at a time. Each task's jobs get a group of their own, `codeman-task-<number>`. `codeman-task.yml` ends with a step that dispatches `codeman.yml` when its task moved, and the run-level `next-run` job goes.
   - (b) **One workflow run per task.** `select` dispatches `codeman-task.yml` as its own workflow run per task, and the main run ends after `select`. Each task's run then starts the next main run. Each task's run needs its context from `select`'s run (a cross-run artifact) and its own `workflow_dispatch` inputs.
   - (c) Keep one run at a time, and only shorten what waits, through the [plan for keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).

   **Recommendation: (a).** It changes the least: the matrix, the artifacts and the secrets stay as they are, and GitHub's own groups serialize `select`. Option (b) shows each task as its own run in the Actions tab, which is clearer, but moves the task's context between runs. **Answer (2026-11-27): as recommended.**
2. **How `select` leaves alone a task that another run is working on.**
   - (a) A claim in the backend. `select` writes it in the same transaction as the batch, from picking the task until its `apply` or `release-pod` ends it. It expires after the agent job's timeout plus an hour, as a run lease does. `select` skips claimed tasks.
   - (b) The stage's label alone. It is set by `select` and changed by `apply`, but labels are not transactional, and a person can change them.
   - (c) The ledger's open runs. Only tasks that run an agent have them, and only from `open-key` on.

   **Recommendation: (a).** It is the only option that covers the gap between `select` and `open-key`, and tasks that only record answers. **Answer (2026-11-27): as recommended.**
3. **The loop's bounds.** Today a run that moved no task starts no other run, and `max-runs` bounds a stage's runs in a row. With several chains, each task's run starts the next one. Options: (a) keep both rules, now per task; (b) add a cap on the runs a repository starts per hour. **Recommendation: (a),** plus a log line when a dispatch finds a pending run already, since GitHub replaces it. **Answer (2026-11-27): as recommended.**
4. **Template version.** This changes both templates: template version 5, with an upgrade entry. Options: (a) one version for every repository of the pool, set together, as `CODEMAN_COMMIT_SHA` is; (b) Codeman reads both versions for a while. **Recommendation: (a),** as for earlier versions. **Answer (2026-11-27): as recommended.**

## Steps

1. **Third-party docs.** Read again the saved pages on concurrency, `workflow_dispatch` and reusable workflows in `docs/web/github/`, and add any page that is missing about a reusable workflow's job-level `concurrency`. Done when this plan records whether a called workflow's jobs may have their own groups, and how `queue` behaves for a job.
2. **Claims.** Following decision 2: the claim's document in `src/store/layout.ts` and `docs/backend/data-layout.md`, written by `select` with the batch and ended by `apply` and `release-pod`. Tests in `src/board.test.ts` and the steps' tests. Done when they pass, including two `select`s that race for one task.
3. **Templates.** Following decision 1: the groups, the dispatch at the end of a task's jobs, and the end of the run-level `next-run`, in `templates/codeman.yml` and `templates/codeman-task.yml`, with `TEMPLATE_VERSION` 5. Tests in `src/templates.test.ts` and `src/action.test.ts`. Done when they pass.
4. **Dispatch.** The `dispatch` job, which wakes other repositories for batches, checks the new groups instead of `codeman`. Done when tested.
5. **Docs.** `docs/runs/runs-and-jobs.md` (one run at a time, the next run, jobs), `docs/runs/batches.md` (waking the other repositories), `docs/installation/upgrading.md` (template version 5) and `docs/installation/setup.md`. Done when `npm run check` passes.
6. **End-to-end.** The responsible person decides whether and where the e2e suite runs: two tasks of different lengths in one repository, and one of another repository on the same pod. Done when the short task's next run starts within a minute of its end, and no task is picked twice.

## Out of scope

- Several runs of the same task at once: a task still runs one stage at a time.
- Keeping or handing over pods: see the [plan for keeping pods only for runs that will use them](2026-11-27-keep-pods-only-for-runs-that-will-use-them.md).
- Other platforms' concurrency, which the platform interfaces leave to each adapter.
