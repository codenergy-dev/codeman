# Task lifecycle

This page says what makes an issue a task, which state labels a task moves through, and how to get a blocked task going again.

## What is a task

- A [task](../glossary.md#task) is an open issue with the `codeman` label, opened by a [maintainer](../glossary.md#maintainer).
- A maintainer applies the label to opt in. Codeman ignores everything else.
- Pull requests are not handled yet.
- A labeled issue that a maintainer did not open is left alone, and its [status comment](../glossary.md#status-comment) says why. See [untrusted input](../security/risks.md#untrusted-input).

## Tasks and states

Each task has at most one state label. A task without one has not started yet (`new`). The labels follow the [nodes](../glossary.md#node) of the repository's [pipeline](pipeline.md); the diagram shows the default pipeline's.

```mermaid
stateDiagram-v2
  state "new, no state label" as new
  state "codeman:planning" as planning
  state "codeman:awaiting-decision" as awaiting
  state "codeman:ready" as ready
  state "codeman:routing" as routing
  state "A routed stage's label" as stage
  state "codeman:awaiting-workflow" as workflow
  state "codeman:blocked" as blocked
  state "codeman:done" as done

  [*] --> new: a maintainer labels the issue
  new --> planning: a run starts the plan
  planning --> new: a monthly budget is reached
  planning --> awaiting: the plan has decisions
  planning --> ready: the plan has none
  planning --> blocked: the plan failed
  awaiting --> ready: every decision answered
  ready --> routing: the next run
  routing --> stage: the route
  routing --> blocked: the route's result cannot be used
  stage --> stage: next stage, partial, out of time
  stage --> routing: fix, or review asks for changes (the entries)
  stage --> awaiting: design or review asks decisions
  stage --> workflow: waits for workflows
  workflow --> stage: awaited runs finished, or continue
  workflow --> done: workflows accepted after review
  stage --> done: review passes
  stage --> blocked: blocked, invalid result, max-runs, branch moved
  blocked --> stage: continue, or workflows accepted
  blocked --> routing: fix, or continue at the route
  done --> routing: fix, or continue
  done --> [*]: the issue closes
```

`/codeman replan` sends any task that has a plan back to `codeman:planning`; the diagram leaves out those arrows. The [commands](commands.md#commands) say in which states each command counts.

| Label | Meaning |
| --- | --- |
| `codeman:planning` | The agent is writing the plan. |
| `codeman:awaiting-decision` | Plan posted; decisions pending. |
| `codeman:ready` | All decisions answered; the next run starts the routing agent. |
| `codeman:routing` | The routing agent is choosing the [routed stages](../glossary.md#routed-stage) that run next. |
| `codeman:researching` | The web stage is recording third-party documentation. |
| `codeman:designing` | The design stage is working. |
| `codeman:coding` | The code stage is working. |
| `codeman:testing` | The test stage is working. |
| `codeman:reviewing` | The review stage is working. |
| `codeman:resolve-conflicts` | The [`resolve-conflicts`](checks-and-hooks.md#resolve-conflicts) stage is merging the default branch, in a pipeline that places it. |
| `codeman:docs` | The [docs](docs-stage.md) stage is checking the documentation, in a pipeline that places it before review. |
| `codeman:preview` | The [preview](preview.md) stage is presenting the finished work, in a pipeline that places it after review. |
| `codeman:<team>` | A [team](teams.md) is working: its members and its merge agent, at once. |
| `codeman:<name>` | A [stage of the repository's own](stage-instructions.md#new-stages) is working: `codeman:<stage>` by default, or the `label` of its instructions. |
| `codeman:awaiting-workflow` | Waiting for workflows the agent asked for; see [on-demand workflows](../runs/changes.md#on-demand-workflows). |
| `codeman:blocked` | Needs human attention. The status comment says how to go on, and the last run comment says why; see [below](#blocked-and-how-to-go-on). |
| `codeman:done` | Reviewed; the pull request is ready for a human review. |

- `select` sets the label of the [stage](../glossary.md#stage) a run starts, at the task's [resume point](pipeline.md#the-resume-point): `codeman:planning`, `codeman:routing`, a routed stage's, or a stage of the repository's own.
- Codeman's labels are created on GitHub the first time a task gets them, a custom stage's too.
- Codeman knows a custom stage's label from the pipeline. A task left with the label of a stage the pipeline no longer has reads as `new`: relabel it by hand.
- `apply` sets the label the run ends in.
- When no settings serve the task's next stage, `select` sets `codeman:blocked` before any run, and the status comment says why.

> [!NOTE]
> A task with more than one state label is invalid: Codeman reports a warning and leaves it alone.

### Tasks from before the pipeline

A task whose [record](../glossary.md#task-record) is from before the pipeline (record version 2 or older) is not read, and nothing moves it on its own. Its status comment says so, and keeps the old record's hidden block.

- `/codeman replan <what to change>` plans it again, with a new record: its decisions start at 1, and its spend table starts over.
- Removing its state label makes it `new`, and the next run plans it from the start.

Its branch and pull request stay: the new plan commits on the same branch when its name is the same.

### A pipeline Codeman cannot run

When `select` cannot run the repository's pipeline, it fails before it picks anything. Each task it would have started keeps its label, and its status comment lists the errors, each with its file and line ([what Codeman enforces](pipeline.md#what-codeman-enforces-and-what-it-teaches)). Fixing the pipeline on the default branch is enough: the next run goes on.

### Waiting for a batch

A task that its [profiles](../settings/profiles.md#how-many-tasks-a-run-takes) serve only in a [batch](../glossary.md#batch) of more tasks than are ready waits. The ready tasks counted are those of its repository or, on a pod, of its [pool of organizations](../glossary.md#pool-of-organizations).

- A waiting task keeps its label.
- Its status comment says how many tasks it waits for, how many are ready, and in how many repositories.
- Every run checks it again.
- A task that another repository's batch reserved runs in this repository's next run, which first checks that it is still ready ([reservations](../runs/batches.md#reservations)).

### Budget refusals

A run refused because the monthly budget, or the organization's, is reached does not block the task:

- the task goes back to the state it was in, and a later run tries again;
- a task refused while planning goes back to `new` (no state label).

A spent task budget blocks the task instead. See [budget](../budget/budget.md).

## Blocked, and how to go on

How to go on from `codeman:blocked` depends on why the task blocked.

| Cause | How to go on |
| --- | --- |
| The routing agent failed, ran out of time, or wrote no output or an invalid one ([when its result cannot be used](stages.md#when-its-result-cannot-be-used)) | `/codeman continue <guidance>` routes again, or `/codeman replan <what to change>` when the plan itself must change |
| A routed stage reported `blocked` | `/codeman continue <guidance>`, or `/codeman replan <what to change>` when the request needs a revised plan |
| A routed stage wrote no result or an invalid one | `/codeman continue <guidance>` |
| A routed stage ran `max-runs` times in a row unfinished | `/codeman continue <guidance>` |
| Someone pushed to the task branch during a routed stage's run, and its changes could not go on top: the new commits change the same paths, which the run comment names ([when the branch moved](../runs/changes.md#when-the-branch-moved-during-the-run)) | `/codeman continue <guidance>`: the stage runs again from the new commits |
| Review asked for changes `max-runs` times in a row | `/codeman continue <guidance>` |
| Planning failed, and the task already had a plan | `/codeman replan <what to change>` |
| The task was never planned: its first plan failed, or no settings serve planning | Remove the `codeman:blocked` label. No command moves a task that has no plan. |
| Codeman could not give the run access to its model: the key job failed, or the workflow does not pass a secret that a provider of the run needs | Fix the cause, then go on as for a failed run of the same stage: `/codeman continue` for routing and the routed stages; `/codeman replan`, or removing the label, for planning |
| The task's budget is spent | `/codeman set task-budget <usd>`, then `/codeman continue` |
| No settings serve the task's next stage | Add the stage to a profile, or a top-level `model`. Then `/codeman continue`, or remove the label when the task was never planned. |

Each [agent run](../glossary.md#agent-run) is a stage, and each stage a node of the [pipeline](pipeline.md). What each one does, from planning to review, is in [stages](stages.md).
