# The pipeline

The [pipeline](../glossary.md#pipeline) is how Codeman works on a task: a GitHub Actions workflow of the repository, `.github/workflows/codeman-task.yml`, whose jobs are the [nodes](../glossary.md#node) Codeman runs. GitHub draws it as a graph in every run. This page says what a node is, how a run goes through the graph, what `select` checks, and how to change the pipeline.

The default pipeline is [`templates/codeman-task.yml`](../../templates/codeman-task.yml): one node per built-in [stage](stages.md), in today's order.

```mermaid
flowchart LR
  plan["plan<br/>entry: new replan"] --> route["route<br/>entry: decisions fix changes"]
  route --> web --> design --> code --> test --> review
```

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
| `stage` | Yes | The node's stage: `plan`, `route`, `web`, `design`, `code`, `test` or `review`. Each stage is one node. |
| `entry` | No | The [triggers](#entries) that start the pipeline at this node, separated by spaces. |
| `setup` | No | The repository's [setup action](../runs/agent.md#the-repositorys-setup-action), for this node's agent. |
| `runner` | No | The `agent` job's runner, `ubuntu-26.04` by default ([what the runner needs](../runs/agent.md#what-the-runner-needs)). |

The node takes the six secrets by name, which a call to another organization's workflow cannot inherit. The default pipeline writes them once, with the anchor `&codeman`, and every other node repeats them with `*codeman`; it does the same for the permissions ([YAML anchors](../web/github/reusing-workflow-configurations.md#yaml-anchors-and-aliases)).

### Outputs

| Output | Holds |
| --- | --- |
| `status` | How the node ended in this run: `done`, `skipped`, `partial`, `out-of-time`, `out-of-budget`, `blocked`, `decisions`, `changes`, `awaiting-workflow`, `failed`, or `waiting` when a budget or a busy profile made it try later. `idle` when it did not work. |
| `result` | The node's outputs, as JSON: its `report`, and the route's choice for the route. A node that did not work in this run gives the value its task record holds, which `select` passes in the task's `results`. |

A job of the repository's own reads them as `${{ needs.code.outputs.status }}`. A called workflow's outputs may read its `inputs`, which is how an idle node gives its recorded result ([contexts](../web/github/contexts-reference.md)).

### What runs in a node

`stage.yml` holds the jobs of one stage: `start`, then `open-key`, `agent`, `close-key`, `apply`, `release-pod` and `next-run` ([jobs](../runs/runs-and-jobs.md#jobs)).

- `start` decides whether the node works in this run, and every other job needs it. It holds no secret and no token.
- `start` always runs, even for an idle node. A node whose jobs are all skipped may show as skipped, and skip the nodes after it; that is not verified on GitHub, so Codeman does not rely on it.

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

Recording answers and accepting workflows are not nodes: they run in `select.yml`'s `settle` job, and the task resumes in the next run ([runs and jobs](../runs/runs-and-jobs.md#jobs)).

### Idle nodes

In this version, one node works per run: the resume point. Every other node is idle.

- An idle node runs its `start` job only, which passes green.
- Its `status` is `idle`, and its `result` is the one its record holds.
- The node that worked ends the task's [claim](../runs/runs-and-jobs.md#claims), and starts the next run when the task moved. That run resumes the task at its next node.

### How a leg goes on

| A node ends with | The task resumes at |
| --- | --- |
| `done` or `skipped` | The next node of its leg. The route keeps only the [routed](../glossary.md#routed-stage) nodes it chose. |
| `partial`, out of time or budget, `blocked`, `awaiting-workflow` | The same node. |
| `decisions` | The `decisions` entry, once they are answered. The plan always ends here, with decisions or none. |
| `changes`, from review | The `changes` entry: a back-edge, taken in the next run. |
| `done`, from review | Nothing: the task is done. |

## What Codeman enforces, and what it teaches

`select` reads `codeman.yml` and the pipeline from the default branch, where the agent cannot change them. A pipeline it cannot run stops `select` before it picks anything: each error names the file and the line, in the log and on the panel of each task the run would have started.

| `select` refuses a pipeline when | Why |
| --- | --- |
| `codeman.yml` has no job that calls a pipeline, or more than one, or calls it otherwise than `./.github/workflows/<file>` or `<owner>/<repository>/.github/workflows/<file>@<ref>` | It must know the graph it runs |
| A job's `needs` names no job of the pipeline, or the `needs` make a cycle | GitHub would refuse it too |
| A node calls `team.yml` or `check.yml` | Reserved: not available yet |
| A node calls another of Codeman's workflows than `stage.yml` | It is no node |
| A node pins a ref that is not a full commit SHA, the nodes pin different commits, or a commit other than `select`'s | One commit of Codeman per run |
| A node has no `stage`, a stage that is not built in, or a stage another node has | A stage is one node, named by its stage |
| A trigger has no entry node, or more than one; an `entry` lists something that is not a trigger | Each trigger needs one place to start |
| `new` or `replan` is on another node than the plan | A task without a plan starts there |
| `decisions`, `fix` or `changes` is on the plan or on review | They need a node between the two |
| No node is the plan, or a node comes before it | Every other stage works from the plan |
| No node is review, a node other than the plan does not come before it, or a node of Codeman's comes after it | Review has the last word |
| A node comes after no entry node | It would never work |

> [!NOTE]
> GitHub checks the called workflows when a run starts: a node that calls a file Codeman's commit does not have, such as `team.yml` today, or that grants a node's jobs less than they ask for, such as `id-token: write`, fails the whole run at its start, before `select` ([reusing workflow configurations](../web/github/reusing-workflow-configurations.md#access-and-permissions-for-nested-workflows)). The Actions tab shows the error, and no panel does. `select`'s checks cover what GitHub accepts.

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
