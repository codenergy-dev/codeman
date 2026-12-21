# Runs and jobs

This page says what starts a [workflow run](../glossary.md#workflow-run), which tasks it takes, and what each of its jobs does.

Codeman is a GitHub Action written in TypeScript. The target repository's workflows call Codeman's own reusable workflows, which run it; see [installation](../installation/setup.md).

| File | Where | Holds |
| --- | --- | --- |
| [`templates/codeman.yml`](../../templates/codeman.yml) | The target repository, as `.github/workflows/codeman.yml` | The triggers, the permissions, a call to `select.yml`, and the `task` matrix that calls the pipeline once per task |
| [`templates/codeman-task.yml`](../../templates/codeman-task.yml) | The target repository, as `.github/workflows/codeman-task.yml` | The [pipeline](../tasks/pipeline.md): one node per stage, each a call to `stage.yml` |
| [`.github/workflows/select.yml`](../../.github/workflows/select.yml) | Codeman's repository | `forward-review`, `select`, `settle` and `dispatch` |
| [`.github/workflows/stage.yml`](../../.github/workflows/stage.yml) | Codeman's repository | One node's jobs, from `start` to `next-run` |

- The target repository pins Codeman's workflows by full commit SHA, the same in both files: [Codeman's commit](#codemans-commit).
- `select` reads the pipeline from the default branch, checks it, and starts each task at one of its nodes ([the pipeline](../tasks/pipeline.md)).
- A called workflow runs with the caller's `github` context and the caller repository's variables ([variables](../web/github/variables-reference.md)), so Codeman's jobs act on the target repository as they did in its own files.
- Codeman's logic reaches GitHub only through interfaces, so other platforms can be added; see [platforms](../development/platforms.md).

## Runs

A run is one execution of `codeman.yml`. It reads the state of every task from GitHub, works on some of them, and each of its tasks may start the next run when its own jobs end.

### What starts a run

| Event | Starts a run when | Notes |
| --- | --- | --- |
| `schedule` | Once a day | |
| `workflow_dispatch` | Always | Used by manual runs, each task's `next-run`, `forward-review` and other repositories' `dispatch`. |
| `issue_comment` | A comment is created, contains `/codeman`, and its author is not a bot | Editing a comment starts no run. Anyone can start one, but `select` ignores comments from non-maintainers, so the run finds nothing new to do. |
| `issues` | The `codeman` label is added or removed, or an issue with it is closed or reopened | So the pool's [board](batches.md#the-board) changes at once. Codeman's own `codeman:*` labels start runs that skip every job. |
| `pull_request_review` | On a pull request from a `codeman/` branch of the same repository, a review by someone other than a bot requests changes or mentions `/codeman` | Forwarded by `forward-review`; see below. |

A review event runs the workflow file of the pull request's branch, which may be older than the default branch's. So its only job, `forward-review`, starts the default branch's workflow with `workflow_dispatch`. It holds no secrets.

### Runs at once

Several runs of a repository may be active at once: each task's jobs end on their own, and its next run starts then. Two of GitHub's concurrency groups and Codeman's claims keep them apart.

| What | Guarantees | Where |
| --- | --- | --- |
| `codeman-select` | One `select` per repository at a time | The `select` job's `concurrency`, in `select.yml` |
| `codeman-task-<number>` | Never two runs of one task's jobs at once, should a claim fail | The `task` job's `concurrency` in `codeman.yml`, per leg. GitHub holds it for the whole called pipeline |
| [Claims](#claims) | No `select` picks a task that another run works on | Codeman's store |

- GitHub keeps at most one pending job per group, and replaces an older pending one ([concurrency](../web/github/control-the-concurrency-of-workflows-and-jobs.md)). A replaced `select` cancels its run, which loses no work: each `select` reads the state of every task from GitHub instead of reacting only to the event that started it, so the next one picks it up. A failed run loses no work either.
- A `select` whose job will be skipped goes to a group of its own, `codeman-skipped-<run id>`, so it never replaces a pending one that has work. Such runs come from a comment without `/codeman`, a `codeman:*` label, or a review that `forward-review` forwards. That group is computed from the event with `select`'s condition. Skipped jobs use no runner minutes, but each such run shows in the Actions tab.
- The groups use GitHub's default queue. `queue: max` would keep every pending job, but act, which runs the [end-to-end suite](../development/e2e/suite.md#acts-limits)'s smoke scenarios, refuses the key ([act's schema](../web/nektos/act-pkg-schema-workflow-schema-json-at-4f41128.md)).

The choice was made in the [plan to start a task's next run when it finishes](../plans/2026-11-27-start-a-tasks-next-run-when-it-finishes.md).

### Claims

A claim says that a run works on a task, from its `select` to the end of the task's [leg](../glossary.md#leg) in that run. It also records the node due next and what each node of the run decided ([several stages per run](../tasks/pipeline.md#several-stages-per-run)).

- `select` claims each task it picks, in the store transaction that forms its [batches](batches.md), and leaves alone the tasks another run claims: it does not pick them, write their panel, or list them on the [board](batches.md#the-board).
- The run's cap counts them: a `select` takes at most its cap less the tasks that other runs of the repository claim. A repository still runs at most its cap of tasks at once.
- Each node's `start` decides in a transaction on the claim: the node due next works, after its [admission](../tasks/pipeline.md#admission) when it is not the first; every other node is marked idle.
- The last node of the leg ends the claim: its `release-pod`, at the end of its jobs, whatever happened to them, once `apply` wrote to GitHub; or the `start` whose admission stopped the leg. While the task goes on to a node that has not decided yet, `release-pod` keeps the claim and makes that node the one due. `settle` ends the claim of a task that does not go on after it. Each ends only its own run's claim.
- A claim that no job ends expires: after the task's agent job's timeout plus an hour, as its run's [reservation](../budget/budget.md#reservations) does; each later node that works pushes it to its own start plus the longest agent job and an hour. The next `select` deletes it.
- A `select` that fails after its transaction ends the claims it wrote, so its tasks do not wait for the expiry.
- A `select` that skips a claimed task with new commands, such as `/codeman continue` posted during its run, marks the claim `wanted`: the task's own jobs then start the next run, which handles them.

The claims are in `organizations/{owner}/claims/` ([data layout](../backend/data-layout.md)).

> [!NOTE]
> Re-running a run's failed jobs runs them without a claim, since its `release-pod` ended it; only the task's group keeps them apart from another run of the task. Re-run the whole workflow instead: its `select` picks again, and takes over its earlier attempt's claims.

### Which tasks a run takes

A run works on as many tasks as the [profiles' counts](../settings/profiles.md#how-many-tasks-a-run-takes) allow, or one when no profile has a count, less the tasks that other runs of the repository [claim](#claims). It picks them in this order:

1. Accepting workflows and recording answers, because they need no LLM. They are no node of the pipeline: `select.yml`'s `settle` job does them.
2. The tasks that another repository's batch reserved for this one ([reservations](batches.md#reservations)).
3. [Batches](batches.md). A profile's count is the size of a [batch](../glossary.md#batch): the tasks that run at once with the same settings. On a pod, a batch may take tasks of the pool's other repositories; on other providers, it is tasks of this run.

A task that no batch of its count completes waits, and so does one whose profile runs as many [instances](../glossary.md#instance) as its [concurrency](../settings/profiles.md#concurrency) allows. A task whose stage nothing serves is blocked.

Once picked:

- Each task runs through its pipeline, at once with the others'. One that fails leaves the others. Its nodes work one after another, from its [resume point](../tasks/pipeline.md#the-resume-point), until one stops the flow; a later node is admitted when it is due.
- Each task's jobs end its claim and start its next run when they end, whatever the run's other tasks do. The run ends when its slowest task does.
- Tasks on pods with the same settings share one pod, whatever run or repository they belong to ([shared pods](../inference/pods.md#shared-pods)).

The choice was made in the [parallel tasks plan](../plans/2026-10-06-parallel-tasks-and-inference-profiles.md) (decisions 1 and 2), and the counts in the [plan for profiles that pick the tasks](../plans/2026-10-08-profiles-pick-the-tasks.md).

### The next run

When a task moved and its leg ended, the `next-run` job of the node that worked last, the last of `stage.yml`, starts another run with `workflow_dispatch`, carrying over a manual run's inputs. The `start` whose admission stopped the leg does so too, and so does `settle`'s last step when the task does not go on in the run. It runs after `release-pod`, so the task's claim has ended before that run's `select` reads it. That run's `select` picks the next tasks, or stops without an LLM when none can move.

| A task that | Counts as moved | Why |
| --- | --- | --- |
| Recorded answers, or accepted workflows | Yes | |
| Got its key, so its agent ran, even if the agent then failed | Yes | |
| Got no key: a budget refused it, a provider's secret is missing, or the key job failed | No | It would be picked again without moving. |
| Got no key because its profile's instances were all busy (`concurrency-reached`) | Yes | The next run's `select` serves it with the next profile, or makes it wait in view, and lists a pod's task on the board. |
| Got no key because its provider had no room for a pod (`profile-unavailable`) | Yes | The next run's `select` sets the profile aside and serves it with the next ([fallback](../settings/profiles.md#fallback)). |
| Waits for more ready tasks | No | No run moves it until there are enough. |

- A task that moved nothing starts no other run, unless its claim is `wanted` ([claims](#claims)), or `release-pod` handed its pod over to ready tasks: then the next run's `select` forms their batch ([handing a pod over](batches.md#handing-a-pod-over)). A hand-over starts it even while the task's leg goes on in this run, as when the node due next cannot use the pod ([keeping](../inference/pods.md#keeping)). The loop is bounded by the budgets, `max-runs` and the states: tasks that are blocked, done or awaiting an answer never start a run.
- `next-run` logs "A run already waits for select" when `codeman-select` has a pending job: GitHub replaces it with the one this dispatch starts, which reads the same state.

## Jobs

Each part of a run, from picking the tasks to applying the agent's work, is its own job, so the workflow graph shows where a run is and where it stopped.

```mermaid
flowchart LR
  subgraph main["codeman.yml, the repository's"]
    callSelect["select"] --> task["task<br/>one per task, at once"]
  end
  subgraph selectYml["select.yml, Codeman's"]
    forward["forward-review<br/>review events only"]
    select["select"] --> settle["settle<br/>answers and accepts"]
    select --> dispatch["dispatch<br/>one per repository to wake"]
  end
  subgraph pipeline["codeman-task.yml, the repository's pipeline"]
    plan["plan"] --> route["route"] --> more["web, design, code, test"] --> review["review"]
  end
  subgraph stageYml["stage.yml, Codeman's, per node"]
    start["start"] --> openkey["open-key"] --> agent["agent"] --> closekey["close-key"] --> apply["apply"] --> release["release-pod"] --> nextrun["next-run"]
  end
  callSelect -.->|calls| select
  task -.->|calls, per task| plan
  route -.->|each node calls| start
```

- `codeman.yml` calls `select.yml`, then the pipeline once per task a node works on, as a matrix (`fail-fast: false`), each leg in its task's group. A leg is named after its task: `#<number> <title>`.
- Each node calls `stage.yml` with the task as it came from `select`, one JSON input, its stage, its entries, and the secrets by name. It may also name the repository's setup action (`setup`) and the `agent` job's runner (`runner`).
- GitHub names each job after the jobs that call it: `Codeman / Select tasks`, or `#1 Add a cache / code / Open key`.
- In each node, `start` decides whether it works, and admits a later node of the run. In an [idle node](../glossary.md#idle-node), every other job is skipped.

One run of one task that runs an agent goes like this:

```mermaid
sequenceDiagram
  autonumber
  actor M as Maintainer
  participant GH as GitHub
  participant S as select
  participant DB as Backend
  participant K as open-key
  participant P as OpenRouter or Runpod
  participant A as agent
  participant C as close-key
  participant AP as apply
  participant R as release-pod
  participant N as next-run

  M->>GH: a command, a label, or a review
  GH->>S: runs codeman.yml
  S->>GH: reads tasks, comments, permissions and settings
  S->>DB: pool, board, batches and claims, with the OIDC token
  S->>GH: sets the stage's label, updates the panel
  S-->>K: the task's inputs
  K->>DB: checks the budgets, reserves the run's limit
  K->>P: creates a key, or joins or creates a pod
  K-->>A: the encrypted key, as a job output
  A->>A: decrypts it, runs the harness as codeman-agent
  A->>P: model requests with the run's key or token
  A->>A: fix pass, seal, collect the changes
  A-->>AP: the codeman-result artifact
  C->>P: disables the key or ends the gateway run, reads the spend
  C->>DB: records the spend, keeps or ends the pod
  AP->>GH: commits, pull request, labels, comments
  R->>DB: ends the keep lease, if the task does not go on, then the claim
  AP-->>N: chain, if the task moved
  N->>GH: starts the next run
```

Jobs that do not apply to a task are skipped:

- a task that only records answers or accepts workflows goes through `settle` in `select.yml`, and not through the pipeline;
- every node that does not work in this run is idle: only its `start` runs ([several stages per run](../tasks/pipeline.md#several-stages-per-run));
- `release-pod` always runs, but releases a pod only after a run whose task kept one; see [self-hosted inference](../inference/self-hosted.md);
- `next-run` runs only when the task moved or its claim was `wanted`, and its leg ended; or when its pod was handed over.

### What each job does

| Job | Runs when | Does |
| --- | --- | --- |
| `forward-review` | A review event passes its condition ([what starts a run](#what-starts-a-run)) | Starts the default branch's workflow with `workflow_dispatch`. |
| `select` | The event passes its condition, one at a time per repository | Reads the settings and `.codemanignore` from the default branch, and the organization's settings from its `settings` input. Declares the organization's [pool](batches.md#pools). Picks the tasks and each one's action, batch and [profile](../settings/profiles.md), leaving alone the tasks other runs [claim](#claims). Updates the pool's board and batches, and claims the tasks it picks. Sets the stage's label (`codeman:planning`, `codeman:routing`, `codeman:coding`, ...). Writes each task's context as an artifact, and lists the repositories to wake (`dispatches`). |
| `settle` | `select` picked tasks to record answers for, or to accept workflows of | Runs `apply` for them: applies the maintainers' answers to the plan, or moves the accepted workflows. When the outcome lets the task go on as `select` predicted, keeps its [claim](#claims) for the node it goes on at, in this run's pipeline; otherwise ends it, and starts the next run. |
| `start` | Always, in each node | Decides, on the claim, whether the node works in this run: it does when it is the node due next. Admits a later node with `select`'s rules, rebuilds its context from the issue and the branch, and records its run in the ledger. When no seat admits it, logs why, puts the task back on the board, ends the claim and starts the next run. Gives the node's other jobs the run's fields: the base commit, the budgets, the inference choice, the agent job's minutes and the ledger run. |
| `dispatch` | `select` listed repositories to wake | Starts the Codeman workflow of each repository of the pool whose tasks a batch this run formed reserved, with the batch IDs as its `batch` input. Logs whether that repository's `codeman-select` group is busy. |
| `open-key` | The node works | Checks the task's and the months' budgets against Codeman's ledger, where it reserves the run's limit. Gives the run access to its model: an OpenRouter key, or a token for a self-hosted model's gateway, on a pod of the [pod registry](../inference/pods.md) that it joins or creates. Opens a run on each [tool's pod](../inference/pods.md#a-tools-pod) at the same time. It first terminates the pool's pods that nothing holds. |
| `agent` | `open-key` opened the run's access | On the pipeline's `runner`, `ubuntu-26.04` by default: checks that the runner holds the jail ([what the runner needs](agent.md#what-the-runner-needs)), and runs the repository's [setup action](agent.md#the-repositorys-setup-action) when the pipeline names one. Then runs the harness on a copy of the checkout, and uploads what it changed as an artifact, even when the agent fails or runs out of time. For a Serverless run, also runs the gateway, outside the sandbox. See [the agent](agent.md). |
| `close-key` | `open-key` created a key or a gateway run, whatever happened after | Ends the run's access: disables the key, or ends the run on its gateway. Reads what the run spent, on a pod with its inference, idle and start costs, and records it in the ledger with what the providers say now of the task's earlier runs. For Serverless, splits the worker's time with the runs that shared it. Reports the task's spend from the ledger. Keeps the pod for the next run on its settings (a keep lease) or leaves it, and terminates it when no other task uses or keeps it. Does the same for each tool's pod's run. |
| `apply` | The node works, once the jobs before it end | Validates the agent's result and writes it to its own task: commits, pull request, labels, run and status comments, spend, and the node's status, outputs and runs in the task record. Says whether the task goes on to another agent run (`continues`), whether it moved (`chain`), and the node's `status` and `result`. |
| `release-pod` | The node works, once the jobs before it end; when the task goes on to the node due next in this run, it keeps the claim and stops there (`goes-on`), after releasing the pods that node cannot use | When `close-key` kept a pod, the agent's or a tool's, and the task does not go on to another run now on a node that can use it ([keeping](../inference/pods.md#keeping)), or `apply` failed, ends the task's keep lease on that pod. When no other task uses or keeps it, hands it over to the pool's ready tasks that a batch on its key takes now ([handing a pod over](batches.md#handing-a-pod-over)), or terminates it. Then ends this run's [claim](#claims) on the task, and says whether another run wanted it (`wanted`), and whether it handed the pod over (`handed-over`). |
| `next-run` | `apply` says the task moved, or `release-pod` that its claim was wanted, unless the task's leg goes on in this run; or `release-pod` handed a pod over, even then | Starts another run, after `release-pod`. Logs when a run already waits for `select`. |

A [check node](../tasks/checks-and-hooks.md#check-nodes) calls `check.yml`, whose jobs run no LLM:

| Job | Runs when | Does |
| --- | --- | --- |
| `start` | Always | Decides whether the check works: its `when` holds, and the run's claim holds a leg. Reads the task branch's and the default branch's heads. |
| `api-check` | A `merge` or `ci` check works, and the task branch exists | Checks through GitHub's API; the `merge` check also runs `git merge-tree` on a checkout. |
| `run-check` | A `run` check works, and the task branch exists | Checks out the branch's head, checks the runner, and runs the command in the agent's jail. |
| `stop` | A `ci` check waits | Ends the claim; starts the next run only when another run wanted the task. |

A [team node](../tasks/teams.md) calls `team.yml`, whose jobs are a stage node's, each for every agent of the team:

| Job | Does, besides what a stage node's job does |
| --- | --- |
| `start` | Admits the merge agent, then each member the round still needs, each with its own ledger run; the agents on one profile share the task's seat. Stops the leg when the merge agent or every member has no seat. Gives the agents, as JSON, in `agents`. |
| `open-key` | Opens each admitted agent's key in order, the merge agent first, each with its share of what remains of the task's budget. On a pod, the agents join the task's seat, each with its own run on the gateway. Gives every key, encrypted, in `keys`. |
| `agent` | Runs every agent at once, each as its own user in its own jail and working copy, with the team's chat, and merges each member's commit into the integration branch. Uploads the integration branch's commits and each agent's output. |
| `close-key` | Ends each agent's access, and records each one's spend. Gives the sum and, in `closed`, each one's. |
| `apply` | Replays the integration branch's commits on the task branch, merges included, and records each member's status ([what lands on the task branch](../tasks/teams.md#what-lands-on-the-task-branch)). |
| `release` | Releases each agent's kept pod, then ends the claim as `release-pod` does. |

Its jobs ask for the permissions and secrets of a stage node's, and its artifacts are named after the team: `codeman-node-<number>-<team>` and `codeman-result-<number>-<team>`.

`select`'s actions are `plan`, `route`, `implement` (with its routed stage), `record` and `accept`, or `none` when nothing can move. The first three are the stage of the task's resume point.

- Only `agent` runs an LLM. The jobs that write to GitHub never run one, and they treat everything the agent produced as untrusted.
- `select`, `open-key`, `close-key` and `release-pod` also record what they did in Codeman's ledger, through the [backend](../backend/backend.md), after their GitHub writes. `agent` never reaches the backend.
- Only `forward-review`, `settle` and `next-run` may start workflows with their token. `codeman.yml` and the pipeline grant `actions: write` for them alone, and every other job asks for less.

### Tokens and permissions

| Job | GitHub token | OIDC token |
| --- | --- | --- |
| `forward-review` | `GITHUB_TOKEN` with `actions: write` only | No |
| `select` | App token: issues write; contents, pull requests, actions and metadata read | Yes, for the [backend](../backend/backend.md) |
| `settle` | App token: contents, issues and pull requests write; for `accept` only, a second token with contents and workflows write. `GITHUB_TOKEN` with `actions: write`, for the next run | Yes, to end the claim |
| `start` | App token: issues write, contents and pull requests read, to read the task and set a later node's label. `GITHUB_TOKEN` with `actions: write`, for the next run when the leg stops | Yes, for the claim and the ledger |
| `dispatch` | App token for that owner, limited to that repository, `actions: write` and `metadata: read`, revoked when its step ends. No permission for its `GITHUB_TOKEN`, and no checkout. | No |
| `open-key` | — | Yes |
| `agent` | `GITHUB_TOKEN` with contents, actions, issues and pull requests read, for workflow results, [attachments](../tasks/attachments.md) and release assets. The agent never sees it. | No |
| `close-key` | — | Yes |
| `apply` | App token: contents, issues and pull requests write | No |
| `release-pod` | — | Yes |
| `next-run` | `GITHUB_TOKEN` with `actions: write`, which also reads `codeman-select`'s pending jobs | No |
| A check's `start` | `GITHUB_TOKEN` with `contents: read` | Yes, to read the claim |
| `api-check` | `GITHUB_TOKEN` with contents, pull requests, checks and statuses read | No |
| `run-check` | `GITHUB_TOKEN` with `contents: read`, for the checkout, which persists no credentials | No |
| A check's `stop` | `GITHUB_TOKEN` with `actions: write`, for the next run | Yes, to end the claim |

`check.yml` takes no secret, so a check node passes none. A check node's job in the pipeline grants contents, pull requests, checks and statuses read, `actions: write` and `id-token: write`; `codeman.yml` grants `checks: read` and `statuses: read` for it.

This table lists only GitHub permissions and the OIDC token. The secrets each job receives, such as the providers' keys and the encryption secret, are in [secrets](../security/secrets.md#permissions-each-job-requests).

### Data between jobs

A task's jobs pass their outputs to each other as one workflow's jobs do. GitHub keeps only one value per output of a matrix, so nothing passes between tasks that way.

| Data | Written by | Read by |
| --- | --- | --- |
| `tasks` output: the context as JSON of each task a node works on, with its `number`, its `title`, the `codeman-commit` that picked it, its resume point (`node`), each node's recorded outputs (`results`) and the `template-version` | `select`, through `select.yml`'s outputs | The `task` matrix, which passes each entry to the pipeline as its `task` input, and each node to `stage.yml` |
| `to-settle` output: the same, for the tasks whose answers to record or workflows to accept | `select` | `settle` |
| `works` output | `start` | The node's other jobs, and its outputs |
| `dispatches` output | `select` | `dispatch` |
| `codeman-task` artifact: each task's context, in `task/<number>.json` | `select` | `start`, and `settle`'s `apply` |
| `codeman-node-<number>-<stage>` artifact: the node's own context: `select`'s, or rebuilt for a later node | `start` | `agent`, `apply` |
| The run's fields: `base-sha`, the budgets, `inference`, `agent-job-minutes`, `ledger-run` | `start`, from `select`'s entry or its own admission | `open-key`, `agent`, `close-key`, `release-pod` |
| `open-key`'s outputs: the encrypted key, the gateway's handle and URL, the budget's figures; the tools' pods' runs (`tool-runs`) and their tokens, encrypted (`encrypted-tool-keys`) | `open-key` | `agent`, `close-key`, `apply`; `tool-runs` also `release-pod` |
| `codeman-result-<number>-<stage>` artifact: what the agent changed, and its output | `agent` | `apply` |
| The Serverless gateway's usage | `agent` | `close-key` |
| `close-key`'s outputs: the run's cost and tokens, the task's spend, the kept pod, and the tools' kept pods (`kept-tool-pods`) | `close-key` | `apply`, `release-pod` |
| `continues` output | `apply` | `release-pod` |
| `chain` output | `apply` | `next-run` |
| `next` output: the node due next | `apply` | `release-pod` |
| `next-keys` output: the settings keys the node due next may run on ([keeping](../inference/pods.md#keeping)) | `apply` | `release-pod` |
| `goes-on` output | `release-pod` | `next-run`, which starts no run while the leg goes on, unless a pod was handed over |
| `status` and `result` outputs | `apply` | The node's outputs, which the pipeline's jobs after it read ([outputs](../tasks/pipeline.md#outputs)) |
| `wanted` output | `release-pod` | `next-run` |
| `handed-over` output | `release-pod` | `next-run` |

The artifacts are kept for one day.

<a id="codemans-checkout"></a>

### Codeman's commit

The target repository pins Codeman's workflows in their `uses:` lines, by full commit SHA: `codenergy-dev/codeman/.github/workflows/select.yml@<sha>` in `codeman.yml`, and `stage.yml@<sha>` in each node of the pipeline. `select` refuses a pipeline whose nodes pin another commit than its own ([what Codeman enforces](../tasks/pipeline.md#what-codeman-enforces-and-what-it-teaches)). That SHA is [Codeman's commit](../glossary.md#codemans-commit). Each job that runs Codeman learns it from GitHub's `job` context ([contexts](../web/github/contexts-reference.md#job-context)), and checks it before anything else:

| Check | From | On failure |
| --- | --- | --- |
| The job's workflow is Codeman's own: `job.workflow_repository` is `codenergy-dev/codeman`, and `job.workflow_sha` is a full SHA | GitHub's `job` context, which GitHub Enterprise Server lacks | The job fails |
| The pin is that full SHA, not a tag or a branch | The ref in `job.workflow_ref` | A warning only |
| The commit is on Codeman's `main` ([Codeman's own code](../security/risks.md#7-codemans-own-code-and-dependencies)) | GitHub's comparison of `main` with the commit | The job fails |
| One commit per run: the commit `select` ran, which it writes in each task's `codeman-commit` | The task's input, in `stage.yml`'s jobs | The job fails, saying to pin the same commit in both files |

The job then checks Codeman out at `job.workflow_sha` into `.codeman/action`, and runs it from there. The `agent` job does so after checking out the repository.

Every Codeman step passes the [template version](../glossary.md#template-version): `select.yml`'s from `codeman.yml`, and each node's from the task's context, where `select` writes it. A step fails before doing anything when the commit expects another one ([installation](../installation/setup.md#5-add-the-workflow-and-settings)). `select` checks the pipeline itself when it reads it.
