---
status: in progress
created_at: 2026-11-27T15:50:00-03:00
updated_at: 2026-11-27T20:40:00-03:00
commit: 7cffbde
---

# Start a task's next run when it finishes

## Goal

When a task's run ends and the task moved, its next run starts at once, instead of when the slowest task of the same workflow run ends. A task no longer waits for unrelated tasks, and a kept pod is still warm when its task comes back.

## Context

- **One run at a time.** `codeman.yml` has a workflow-level `concurrency` group, `codeman`, so only one run per repository is active, and no two runs work on the same task ([one run at a time](../runs/runs-and-jobs.md#runs-at-once), as it was before this plan).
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

## Design

Written on 2026-11-27, before the code, from the decisions above. It refines them where the code showed a gap; nothing here changes their scope.

### Groups

| Where | Group | Queue | What it guarantees |
| --- | --- | --- | --- |
| `select` in `codeman.yml` | `codeman-select`, or `codeman-skipped-<run id>` when `select`'s condition is false | GitHub's default: one running, one pending, a newer pending one replaces the older | One `select` of a repository at a time. A replaced run loses nothing: each `select` reads every task's state |
| `task`, the job of `codeman.yml` that calls `codeman-task.yml`, per leg | `codeman-task-<number>` | The default | Two runs never run one task's jobs at once, should a claim fail. GitHub holds a calling job's group for the whole called workflow ("reusable-workflow leases", [concurrency groups](../web/github/rest-api-endpoints-for-actions-concurrency-groups.md#get-a-concurrency-group-for-a-repository)) |

- A job that calls a reusable workflow may have a group (`jobs.<job_id>.concurrency` is among its keys, [reusing workflow configurations](../web/github/reusing-workflow-configurations.md#supported-keywords-for-jobs-that-call-a-reusable-workflow)), and so may the called workflow's own jobs, whose groups must then differ from the caller's when they cancel in progress. A group per job of `codeman-task.yml` would let another run's job slip in between two jobs of a task, so the group is on the calling job.
- A job's `queue` behaves as a run's: `single`, the default, keeps one pending job and cancels it for a newer one; `max` keeps up to 100 pending, in order ([concurrency](../web/github/control-the-concurrency-of-workflows-and-jobs.md#using-concurrency-in-different-scenarios)).
- `codeman.yml` has no workflow-level group any more, and no `next-run`.
- No `queue: max`: act 0.2.89's schema refuses the key ("Unknown Property queue"), which would stop the act scenarios, and the claims make a second leg of one task the exception.
- The skipped group stays on `select`: GitHub does not say whether a job's `if:` is read before its group, so a skipped `select` must not replace a pending one either way.

### Claims

- **Where.** `organizations/{owner}/claims/{owner%2Fname#number}`: `repository`, `number`, `workflowRun`, `attempt`, `claimedAt`, `expiresAt`, and `wanted` once another `select` found new work for the task. Under the organization, not the pool, so a pool that changes keeps its claims.
- **Written** by `select`, in the transaction that honors reservations and forms batches, for every task it starts: tasks of batches, reserved tasks, and tasks without an agent. That transaction reads the repository's claims first, and leaves claimed tasks out: they are not honored, not formed, and not on the board's snapshot, so no other repository reserves them.
- **Expiry.** The claim time plus the task's agent job minutes plus an hour (`reservationMs`), from its settings with its profile. The transaction also deletes the repository's expired claims.
- **Ended** by the `release-pod` job, which now runs at the end of every task's jobs (`always()`), after `apply`. The decision named `apply` too, but `apply` has no OIDC token, and the claim must outlast `apply`'s writes to GitHub: a `select` between them would read the task's old state and pick its stage again. `release-pod` still releases the kept pod only when `close-key` kept one and the task does not go on. It ends only its own run's claim.
- **A `select` that fails** after its transaction ends the claims it wrote, best effort, so its tasks do not wait for the expiry.
- **The run's cap** counts the repository's claims: a `select` takes at most its cap less the tasks other runs hold, so a repository still runs at most its cap of tasks at once.

### The next run

`codeman-task.yml`'s last job, `next-run`, after `apply` and `release-pod`, with `actions: write` and no secret, dispatches `codeman.yml` when:

1. `apply`'s `chain` output is true: the task moved, as before, now per task. The `codeman-chain-` artifacts go: a called workflow's job outputs are per leg.
2. or `release-pod`'s `wanted` output is true: another `select` skipped the claimed task while it had new commands, such as a `/codeman continue` posted during its run. Without it, a run that moved nothing would leave the command to the next schedule; the group used to queue the comment's run behind it.

It logs when `codeman-select` already has a pending run, which this dispatch replaces. It carries over a manual run's inputs from `github.event.inputs`, which a called workflow shares with its caller, and dispatches `codeman.yml` by its file name, as the `dispatch` job does.

### Races

| Race | What handles it |
| --- | --- |
| Two `select`s of one repository | `codeman-select`: one at a time. Their transactions would also conflict on the claims they read and write, so one of them retries and finds the other's claims |
| A task's dispatch while another task's jobs run | The new `select` skips the claimed task, and picks the moved one and others, within the cap less the claims |
| The dispatch of a task that just moved | `next-run` needs `release-pod`, so the claim has ended before the run it dispatches can start `select` |
| A `select` already running when a claim ends | It skipped the task; the ended task's dispatch waits as the pending run, and its `select` reads the new state |
| Reservations by other repositories' batches | The snapshot leaves claimed tasks out, in the same transaction that writes the claims; a reserved task that became claimed is dropped. The `dispatch` job checks `codeman-select` instead of `codeman` |
| Scheduled, comment, label and review runs | They all pass through `codeman-select`, and skip claimed tasks. A claimed task with new commands is marked `wanted`, and its own jobs start the run that handles them |
| Runs whose jobs are all skipped | `select`'s group is `codeman-skipped-<run id>` for them, as the workflow's group was |
| A run that failed or was cancelled | `release-pod` runs with `always()`, so it ends the claim after a failed or cancelled job. A claim it could not end expires |
| `max-runs` | Unchanged: `select` counts a stage's runs in a row from the task's history, per task |
| A task that moved nothing | No dispatch, as before, unless it is `wanted` |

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
