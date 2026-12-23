# The pipeline

The [pipeline](../glossary.md#pipeline) is how Codeman works on a task: a GitHub Actions workflow of the repository, `.github/workflows/codeman-task.yml`, whose jobs are the [nodes](../glossary.md#node) Codeman runs. GitHub draws it as a graph in every run. This page says what a node is, how a run goes through the graph, what `select` checks, and how to change the pipeline.

## The default pipeline

The default pipeline is [`templates/codeman-task.yml`](../../templates/codeman-task.yml). Between the plan and review, it resolves conflicts with the default branch, runs the [stages](stages.md) the route chose at once, as a [team](teams.md), and checks the documentation; after review, it presents the work.

```mermaid
flowchart LR
  plan["plan<br/>entry: new replan"] --> route["route<br/>entry: decisions fix changes"]
  route --> check["merge-check"] --> resolve["resolve-conflicts<br/>when conflicts"] --> build["build<br/>a dynamic team"]
  route --> build
  build --> docs --> review --> preview
```

| Node | Calls | Works |
| --- | --- | --- |
| `plan` | `stage.yml` | On a new task and `/codeman replan` |
| `route` | `stage.yml` | On answered decisions, `/codeman fix` and review's changes; it chooses the routed stages |
| `merge-check` | `check.yml` | On every leg that reaches it: whether the task branch merges into the default branch ([check nodes](checks-and-hooks.md#check-nodes)) |
| `resolve-conflicts` | `stage.yml` | When the check found conflicts, by its `when` |
| `build` | `team.yml` | When the route chose one of its possible members: `web`, `design`, `image`, `video`, `audio`, `model-3d`, `assets`, `code` and `test`, with the merge agent beside them ([dynamic teams](teams.md#dynamic-teams)) |
| `docs` | `stage.yml` | On every leg that reaches it ([the docs stage](docs-stage.md)) |
| `review` | `stage.yml` | On every leg that reaches it, with the last word |
| `preview` | `stage.yml` | Once review passed; the pull request is marked ready when it ends ([preview](preview.md)) |

- **The team needs `route` directly**, beside `resolve-conflicts`, to read the route's `stages` output.
- **One more agent per leg:** each leg whose route chose a member runs the merge agent beside the members.
- **Single nodes instead:** a commented `code` node shows a single-stage node, with `setup`, `runner`, `instructions`, `changes`, `before`, `after` and `after-attempts`. To run the routed stages one after another, replace the team with such nodes, in order. A stage with a node of its own leaves the dynamic team, so the team may stay for the others.
- **Earlier copies** keep their pipeline: the template stays version 7, and only a new copy holds this one ([upgrading](../installation/upgrading.md#media-stages-in-teams-and-the-assets-stage)).

## Nodes

A node is a job that calls Codeman's `stage.yml`, pinned to [Codeman's commit](../runs/runs-and-jobs.md#codemans-commit):

```yaml
  route:
    needs: plan
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: route
      entry: decisions fix changes
    secrets: *codeman
```

### Inputs

| Input | Required | Holds |
| --- | --- | --- |
| `task` | Yes | The task's context from `select`. Pass `${{ inputs.task }}` as it is. |
| `stage` | Yes | The node's stage: `plan`, `route`, `web`, `design`, `code`, `test`, `review`, [one Codeman publishes besides them](stages.md#stages-codeman-publishes-besides-the-seven) but `merge`, or one of the repository's own ([new stages](stage-instructions.md#new-stages)). Each stage is one node. |
| `entry` | No | The [triggers](#entries) that start the pipeline at this node, separated by spaces. |
| `setup` | No | The repository's [setup action](../runs/agent.md#the-repositorys-setup-action), for this node's agent. |
| `runner` | No | The `agent` job's runner, `ubuntu-26.04` by default ([what the runner needs](../runs/agent.md#what-the-runner-needs)). |
| `instructions` | No | Another file of the stage's [instructions](stage-instructions.md): a Markdown file of the repository, or `<owner>/<repository>/<path>@<commit>`. Without it, `.codeman/stages/<stage>.md`, else Codeman's built-in. |
| `changes` | No | The paths the stage may change, in `.gitignore` syntax, separated by spaces or lines, or `none`. It narrows what its instructions allow, never widens it ([changes](stage-instructions.md#changes)). |
| `when` | No | Whether the node works in this run, as GitHub evaluates it; `true` by default. A due node whose `when` is false is skipped ([`when`](checks-and-hooks.md#when)). |
| `before`, `after` | No | The repository's commands around the agent, one per line, run in its jail ([hooks](checks-and-hooks.md#hooks)). |
| `after-attempts`, `hook-minutes` | No | The most fix passes the `after` hooks start, 2 by default, and each hook's limit, 10 minutes by default. |

The node takes the six secrets by name, which a call to another organization's workflow cannot inherit. The default pipeline writes them once, with the anchor `&codeman`, and every other node repeats them with `*codeman`; it does the same for the permissions ([YAML anchors](../web/github/reusing-workflow-configurations.md#yaml-anchors-and-aliases)).

### Outputs

| Output | Holds |
| --- | --- |
| `status` | How the node ended in this run: `done`, `skipped`, `partial`, `out-of-time`, `out-of-budget`, `blocked`, `decisions`, `changes`, `awaiting-workflow`, `failed`, or `waiting` when a budget or a busy profile made it try later. `idle` when it did not work. |
| `result` | The node's outputs, as JSON: its `report`, the route's choice for the route, and the stage's [declared outputs](stage-instructions.md#declared-outputs). A node that did not work in this run gives the value its task record holds, which `select` passes in the task's `results`. |
| `stages` | The route node's choice, its stages separated by spaces, for a [dynamic team](teams.md#dynamic-teams); empty for other nodes, and when the node did not work in this run. |

A job of the repository's own reads them as `${{ needs.code.outputs.status }}`, and a node's `when` as well. A called workflow's outputs may read its `inputs`, which is how an idle node gives its recorded result ([contexts](../web/github/contexts-reference.md)).

### What runs in a node

`stage.yml` holds the jobs of one stage: `start`, then `open-key`, `agent`, `close-key`, `apply`, `release-pod` and `next-run` ([jobs](../runs/runs-and-jobs.md#jobs)).

- `start` decides whether the node works in this run, and admits a later node of the run; every other job needs it. It holds an OIDC token for Codeman's store, an App token that reads the task and sets the node's label, and `actions: write` to start the next run when its admission stops the leg. It runs no LLM and none of the repository's code.
- `start` always runs, even for an idle node. A node whose jobs are all skipped may show as skipped, and skip the nodes after it; that is not verified on GitHub, so Codeman does not rely on it.

### Team nodes

A job that calls Codeman's `team.yml` is a team node: several stages at once, each by its own agent, with a merge agent that integrates their commits and a chat between them. It is one node, named by its `team` input, and admits each of its agents separately. See [teams](teams.md).

### Check nodes

A job that calls Codeman's `check.yml` is a check node: a `merge`, `ci` or `run` check without an LLM, whose outputs feed the `when` of the nodes after it. It is no stage: legs pass through it. See [checks and hooks](checks-and-hooks.md).

## Entries

A trigger starts the pipeline at the node whose `entry` lists it.

| Trigger | When | Default entry |
| --- | --- | --- |
| `new` | A task without a plan | `plan` |
| `replan` | `/codeman replan` | `plan` |
| `decisions` | Every decision is answered, or the plan has none | `route` |
| `fix` | `/codeman fix`, or a review that requests changes | `route` |
| `changes` | The review stage asks for changes | `route` |

A trigger starts a **leg**: its entry node, then the nodes after it in the graph, in an order that respects every job's `needs`.

## The resume point

For each task it picks, `select` sets the node the task resumes at:

1. A trigger sends the task to its entry node.
2. Otherwise the task resumes where its [record](../glossary.md#task-record) says it stopped: a node that ended `partial`, `blocked`, out of time or budget, or awaiting workflows, or the next node of its leg.
3. A task with nothing next, as when it is done, or was blocked before any leg, resumes at the `decisions` entry on `/codeman continue`.

Recording answers and accepting workflows are not nodes: they run in `select.yml`'s `settle` job ([runs and jobs](../runs/runs-and-jobs.md#jobs)), and the task goes on at its resume point in the same run when their outcome allows it.

<a id="idle-nodes"></a>

### Several stages per run

A run goes through the task's leg from the resume point, one node after another, until a node stops the flow. Each node's `start` decides, in a transaction on the task's [claim](../runs/runs-and-jobs.md#claims):

1. The node due next works. `select` admitted the first node of the leg with its batches; a later node is [admitted](#admission) by its own `start`, when it is due.
2. A node due next whose `when` is false is skipped: the next node of its leg becomes due, or the leg ends there ([`when`](checks-and-hooks.md#when)).
3. Every other node is idle: one before the resume point, a routed node the route did not choose, one after a node that stopped the flow, and a node of a parallel branch that is not due when GitHub starts it. Nodes of a run work one at a time, so two agents never commit to the task branch at once.
4. When a node finishes and the task goes on to the node due next, its `release-pod` keeps the claim, and the pod it kept; that node works next, in the same run.
5. Otherwise the leg ends: the node's `release-pod` ends the claim, releases a kept pod, and starts the next run when the task moved. The leg ends after a gate, `blocked`, `partial`, review's `changes` or done, and when the node due next already decided idle in this run, such as a back-edge to a node before it. A `ci` check that still waits also ends it ([checks](checks-and-hooks.md#what-a-check-does-to-the-flow)).

```mermaid
sequenceDiagram
  participant S as select
  participant R as route
  participant C as code
  participant V as review
  S->>R: claims the task, admits route: due next
  R->>R: works, chooses code and review
  R->>C: release-pod: code is due, the claim stays
  C->>C: start admits it, then it works
  C->>V: release-pod: review is due
  V->>V: start admits it, then it works, and passes
  V->>V: release-pod ends the claim, starts the next run
```

- An idle node runs its `start` job only, which passes green. Its `status` is `idle`, and its `result` is the one its record holds.
- Recording answers and accepting workflows run in `select.yml`'s `settle` job. When its outcome lets the task go on, as `select` predicted (every decision answered, or workflows accepted for a task blocked at a node), the task goes on at that node in the same run: the node's `start` admits it. Otherwise `settle` ends the claim and starts the next run.
- Each node that starts working pushes the claim's expiry to its own start, plus the longest agent job and an hour.

### Admission

A later node is admitted on demand, by its `start`, with the rules `select` forms [batches](../runs/batches.md) by: the offers of its stage in the profiles' order, fallback, `warm-pods`, free seats from live pods, the pods `concurrency` still allows and open runs, and providers set aside.

| The node's stage is served by | It is admitted when |
| --- | --- |
| A profile, or the top level, at a count of 1 | Its key has a free seat: a live pod's, or one its `concurrency` allows |
| A profile at larger counts only, such as `min-tasks: 2` | A live pod of its key has a free seat: a task arriving mid-run joins one, and never forms a batch alone |

- When the first offer has no seat, the next one is tried, as `select` falls back. With `warm-pods: first`, an offer that needs a new pod gives way to a later profile's live pod.
- `open-key` then uses that seat, as it uses `select`'s batch.
- When no offer has a seat, the leg stops before the node. Its `start` logs why, as `select`'s lines for a profile it skipped do; puts the task back on the pool's [board](../runs/batches.md#the-board) when a pod could serve it; ends the claim; and starts the next run, whose `select` resumes the task at that node, or makes it wait in view.
- Pre-warming the next node's pod while the previous one works is not done: it is a suggested improvement.

## What Codeman enforces, and what it teaches

`select` reads `codeman.yml` and the pipeline from the default branch, where the agent cannot change them. A pipeline it cannot run stops `select` before it picks anything: each error names the file and the line, in the log and on the panel of each task the run would have started.

| `select` refuses a pipeline when | Why |
| --- | --- |
| `codeman.yml` has no job that calls a pipeline, or more than one, or calls it otherwise than `./.github/workflows/<file>` or `<owner>/<repository>/.github/workflows/<file>@<ref>` | It must know the graph it runs |
| A job's `needs` names no job of the pipeline, or the `needs` make a cycle | GitHub would refuse it too |
| A node calls another of Codeman's workflows than `stage.yml`, `check.yml` or `team.yml` | It is no node |
| A [team](teams.md#members) lists members it cannot run | Its agents must commit work that one node can apply |
| A check node's `check` is not `merge`, `ci` or `run`; a `run` check has no `run`, or another check has one; a check lists an `entry`; its `timeout-minutes` or `wait-minutes` is not a whole number up to 60 | Its jobs need them ([check nodes](checks-and-hooks.md#check-nodes)) |
| A node that lists an `entry` has a `when` | A skip would lose the trigger that starts the leg |
| A node whose stage commits nothing has `after` hooks | Their fix pass could change nothing |
| A node pins a ref that is not a full commit SHA, the nodes pin different commits, or a commit other than `select`'s | One commit of Codeman per run |
| A node has no `stage`, a stage whose name is not lowercase letters, digits and hyphens, or a stage another node has | A stage is one node, named by its stage |
| A node's stage has no [instructions](stage-instructions.md), or their file is invalid, or its `instructions` or `changes` are | The agent must be told its work, and its contract must be clear; each error names the file and the line |
| Two stages have one label | A label tells the task's state |
| A trigger has no entry node, or more than one; an `entry` lists something that is not a trigger | Each trigger needs one place to start |
| `new` or `replan` is on another node than the plan | A task without a plan starts there |
| `decisions`, `fix` or `changes` is on the plan or on review | They need a node between the two |
| No node is the plan, or a node comes before it | Every other stage works from the plan |
| No node is review, a node other than the plan does not come before it, or a built-in stage comes after it | Review has the last word |
| A node after review is routed, or may report `awaiting-workflow` | The route ends with review, which sees the workflows first |
| A [`docs`](docs-stage.md) node does not come before review | Review sees what it changed |
| A [`preview`](preview.md) node does not come after review | It presents the work review passed |
| A node comes after no entry node | It would never work |

> [!NOTE]
> GitHub checks the called workflows when a run starts: a node that calls a file Codeman's commit does not have, such as `team.yml` at a commit before teams, or that grants a node's jobs less than they ask for, such as `id-token: write`, fails the whole run at its start, before `select` ([reusing workflow configurations](../web/github/reusing-workflow-configurations.md#access-and-permissions-for-nested-workflows)). The Actions tab shows the error, and no panel does. `select`'s checks cover what GitHub accepts.

Codeman teaches the rest, and the maintainer answers for it:

- Pin every `uses:` to a full commit SHA. `select` warns when `codeman.yml` calls a pipeline in another repository at a tag or a branch.
- Never give Codeman's secrets to other actions or workflows.
- Give your own jobs minimal `permissions`. The pipeline's `permissions: {}` gives them none unless they ask.
- Never check out the task branch and run its code in a job with secrets.
- A pipeline in a public repository is readable by anyone.

See [risks](../security/risks.md).

## Examples

### Without a route

A pipeline without the routing agent lists `decisions fix changes` on its first stage after the plan. Answered decisions start code, and review's changes send the task back to it.

```yaml
jobs:
  plan:
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: &permissions
      contents: read
      actions: write
      issues: read
      pull-requests: read
      id-token: write
    with:
      task: ${{ inputs.task }}
      stage: plan
      entry: new replan
    secrets: &codeman
      CODEMAN_GITHUB_APP_PRIVATE_KEY: ${{ secrets.CODEMAN_GITHUB_APP_PRIVATE_KEY }}
      # ... the other five, as in the template
  code:
    needs: plan
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: code
      entry: decisions fix changes
    secrets: *codeman
  review:
    needs: code
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: review
    secrets: *codeman
```

### A job of your own

A job between two nodes runs in every run of the task. It reads a node's outputs through `needs`, and needs no secret of Codeman's.

> [!WARNING]
> A job of yours that fails skips the nodes after it in that run. When the node that works is one of them, the task's claim is not ended, and the task waits for its expiry ([claims](../runs/runs-and-jobs.md#claims)).

```yaml
  notify:
    needs: code
    runs-on: ubuntu-26.04
    permissions: {}
    steps:
      - run: echo "code is $STATUS"
        env:
          STATUS: ${{ needs.code.outputs.status }}
  test:
    needs: [code, notify]
    # ... the test node
```

### A pipeline shared by several repositories

`codeman.yml` may call a pipeline in another repository, pinned by commit:

```yaml
  task:
    uses: organization-a/repository-a/.github/workflows/codeman-task.yml@<full commit SHA>
```

- GitHub runs a public repository's workflow for a private caller, across organizations ([access to reusable workflows](../web/github/reusing-workflow-configurations.md#access-to-reusable-workflows)).
- `select` reads it through the platform's interface, with the App's token, at the commit `codeman.yml` pins.
