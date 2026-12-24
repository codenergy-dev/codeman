# Stages

Every [agent run](../glossary.md#agent-run) is a [stage](../glossary.md#stage): one run, one agent. Each stage is a [node](../glossary.md#node) of the repository's [pipeline](pipeline.md), which says their order and where each trigger starts. This page says what each stage does, how routing chooses them, and what each outcome leads to, in the default pipeline.

Each stage's work is in its [instructions](stage-instructions.md), a Markdown file: Codeman's built-ins are in [`stages/`](../../stages/plan.md), and a repository may override or extend them, or add stages of its own. The texts this page describes are the built-ins'.

## The seven stages

A [task](../glossary.md#task) goes through up to seven stages, in the default pipeline's order. Routing runs again whenever the task needs to know what comes next.

| Stage | Name | Routed | Does |
| --- | --- | --- | --- |
| [Planning](#planning) | `plan` | No | The plan, with the decisions the maintainers answer before anything else runs. It changes nothing but the plan. |
| [Routing](#routing) | `route` | No | Chooses which of the routed stages run next, each with a brief for its agent. It changes nothing. |
| Web | `web` | Yes | The documentation of the third-party services the task relies on, in `docs/web/`, following the rules for [third-party documentation](../runs/changes.md#third-party-documentation). It changes nothing else but the plan. |
| Design | `design` | Yes | Flowcharts in Mermaid (`docs/flows/*.md`), screen drafts in plain HTML (`docs/design/*.html`) and their images (`docs/screenshots/*.png`, rendered with the runner's headless Chrome), linked from the plan. When a [generator](generator-tools.md) serves it, it may also generate the images a draft needs, in `docs/design/`. It may ask the maintainers decisions, such as a choice between two layouts. |
| Code | `code` | Yes | The implementation, with unit tests for the code it writes, and the documentation it changes. |
| Test | `test` | Yes | Integration and end-to-end tests where they apply, more unit tests where coverage is thin, and every check the repository has. What can only be tested outside the [task branch](../glossary.md#task-branch) (a deploy, a release) goes in a "Manual tests" section of its report, which the pull request's description shows; it is no reason to block. |
| Review | `review` | Yes, always last | A critical review against the plan and the decisions, and a merge of the default branch in its sandbox to find conflicts and integration problems early. It changes nothing; its report goes on the pull request. It is not an approval to merge. |

- Five of the seven are [routed](../glossary.md#routed-stage), and so are the [media stages](media-stages.md) and [`assets`](assets-stage.md). The routing stage chooses among the routed nodes after it in the pipeline, a team's routed members included. In the [template's](pipeline.md#the-default-pipeline), those are review and the nine possible members of its [dynamic team](teams.md#dynamic-teams), which work at once.
- Review always runs, last, and has the last word on whether the task is done. A pipeline must have it last ([what Codeman enforces](pipeline.md#what-codeman-enforces-and-what-it-teaches)).
- The others run only when the route chooses them.
- Every task of the default pipeline therefore goes through planning, routing and review, at least. A pipeline without a route runs every node of its leg ([without a route](pipeline.md#without-a-route)).

```mermaid
flowchart TD
  plan["plan<br/>writes the plan and its decisions"]
  answers{{"maintainers answer<br/>recorded, not a stage"}}
  route["route<br/>chooses the stages, one brief each"]
  feedback["a fix request, or a review<br/>that requests changes"]
  pr(["codeman:done<br/>pull request ready for review"])

  plan -->|decisions| answers
  plan -->|none| route
  answers --> route
  feedback --> route

  subgraph routed["Routed stages, in this order, only review required"]
    direction LR
    web["web"] --> design["design"] --> code["code"] --> test["test"] --> review["review"]
  end

  route -->|chosen stages| routed
  design -->|decisions| answers
  review -->|decisions| answers
  review -->|changes| route
  review -->|done| pr
  code -.->|opens| draft(["draft pull request"])
```

### Stage names

- The name is how the settings and Codeman's outputs refer to a stage. A [profile](../glossary.md#profile)'s `stages` condition takes any of them, and the names of the pipeline's own stages ([profiles](../settings/profiles.md)).
- A name that is neither one of the seven nor [one Codeman publishes besides them](#stages-codeman-publishes-besides-the-seven) is a stage of the repository's own, with its own instructions, label, statuses and outputs ([new stages](stage-instructions.md#new-stages)).
- A stage that no profile serves, at any count of the run's tasks, and that the top level cannot serve for want of a `model`, blocks the task when it reaches it ([how many tasks a run takes](../settings/profiles.md#how-many-tasks-a-run-takes)).
- Each stage that works on a task sets its state label, from `codeman:planning` to `codeman:reviewing` ([states](lifecycle.md#tasks-and-states)).

### Stages Codeman publishes besides the seven

A pipeline places them, as the [template](../../templates/codeman-task.yml) does:

| Stage | Does | Routed | A team's member | In the template |
| --- | --- | --- | --- | --- |
| `resolve-conflicts` | Merges the default branch into the task branch and resolves the conflicts; Codeman commits a real merge ([checks and hooks](checks-and-hooks.md#resolve-conflicts)) | No: it works when its `when`, after a merge check, holds | No | After the merge check |
| `docs` | Checks the documentation the task changed or affects, and fixes it: true to the code, coherent, unambiguous and concise. It changes documentation only ([the docs stage](docs-stage.md)) | No: its node works on every leg that reaches it | Yes | Before review |
| `preview` | Presents the finished work, once review passed it: screenshots, recordings or explanatory images in `docs/preview/<the plan's name>/`, which the issue shows inline ([preview](preview.md)) | No: it works after review | No | After review |
| `image`, `video`, `audio`, `model-3d` | Make one kind of media each, with the [generator tools](generator-tools.md) of its kind, or by other means without them ([media stages](media-stages.md)) | Yes | Yes | Possible members of the team |
| `assets` | Makes media of any kind, with the generator tools profiles serve it, or by other means ([the assets stage](assets-stage.md)) | Yes | Yes | A possible member of the team |

Each one's label is `codeman:<stage>`, such as `codeman:resolve-conflicts`.

`merge` is a [team's](teams.md) merge agent: it resolves the conflicts between the members' commits, and guides them through the team's chat. Only teams run it, never a node of its own ([the merge agent](teams.md#the-merge-agent)).

### What is not a stage

Recording the maintainers' answers and accepting workflows run no agent. So they are not stages, and no profile applies to them.

## Planning

1. `select` picks a `new` task, one left in `planning` by an interrupted run, or one with a `/codeman replan` request. It chooses the branch `codeman/<issue>-<slug>` and the plan path `docs/plans/<date>-<slug>.md`.
2. `agent` gives the harness a task file with the rules, the issue and the maintainer comments. The agent writes the plan and `.codeman/output.json`, which lists the decisions: a title, a question, options and a recommendation each. See [agent output](../runs/agent.md#agent-output) for its limits.
3. `apply` accepts only the plan file; other changes are ignored and listed in the run comment. It validates `output.json` strictly and commits the plan to the task branch through the Git Data API. It sets `codeman:awaiting-decision`, or `codeman:ready` when there are no decisions.

If the agent fails, runs out of time or produces an invalid result, the task becomes `codeman:blocked`.

### Revised plans

A revised plan comes from `/codeman replan`.

- It keeps the decisions settled so far, with their numbers and answers.
- The agent numbers its new decisions after every earlier one, so one number never means two decisions.
- The plan's `## Answers` section lists the settled answers from the start.

| The [task record](../glossary.md#task-record) keeps | What starts over |
| --- | --- |
| The spend table | The routed stages' progress, from design |
| The pull request | The decisions comment: the revised decisions get a new one, after the run comments before it, unless the revised plan has none |
| The handled accepts | |
| The routed stages' reports | |
| The suggested squash message | |

## Routing

### When it runs

In the default pipeline, the route node holds the `decisions`, `fix` and `changes` [entries](pipeline.md#entries), so the routing agent runs whenever the task needs to know what comes next:

- after the decisions are answered, or when the plan has none;
- after a `fix` request;
- after review asks for changes.

It reads the plan, the decisions, the requests, the earlier run comments and the task branch's changes.

### What it chooses

- The routed stages that run, among the routed nodes after it in the pipeline and in their order, each with a brief for its agent, always ending with review. Its prompt lists only those, each with its instructions' `description`: built-ins, the media stages, `assets`, and the repository's own stages whose instructions say `routed: true`.
- The routed stages it leaves out, each with a reason. None of the routed stages before review is required: each task has its own needs.
- The routed nodes it did not choose are idle in the runs that follow, until the next leg.

Its run comment shows the route, the briefs and the reasons. Its file changes are discarded. The stages of a route read the requests the router handled, as well as newer ones.

When no routed stage but review should run, the route is review alone, and the router's brief says why: review decides. This happens when the request is already done, or when it needs a revised plan. On a task branch that changes nothing but the plan, review reports `blocked` when the task needed no change, so a maintainer closes the issue; no pull request opens.

A route without review is an invalid result.

### When its result cannot be used

When the routing agent failed, ran out of time, wrote no `output.json`, or wrote an invalid one, the task goes to `codeman:blocked`:

- No routed node runs: the nodes after the route in the same run are idle, and a [dynamic team](teams.md#dynamic-teams) runs no member and no merge agent.
- The run comment gives the reason, then how to try again:
  - `/codeman continue <guidance>` routes again, and the routing agent reads the guidance.
  - `/codeman replan <what to change>` revises the plan, when the plan itself must change.
  - When the agent did not finish, the run's log says why; if it ran out of time, raise `agent-minutes` for the route.
- The requests the route saw, a `/codeman fix` or a review's changes, stay for the next route: it reads them again beside the guidance, and so do the stages it chooses.

> [!NOTE]
> A task whose record has no route, from before routing, still runs the routed nodes of its leg in the pipeline's order, every member of a dynamic team included.

### What does not route

`/codeman continue`, accepting workflows and an unfinished stage go on at the node where the task stopped ([the resume point](pipeline.md#the-resume-point)); they do not route, unless the route is that node.

## Running a routed stage

1. `select` picks the task and its node, the [resume point](pipeline.md#the-resume-point), and sets the stage's label. The agent starts from the head of the task branch, with the default branch's history. It gets the notes the previous node left and the router's brief.
2. Each stage's agent but review's first decides whether its stage has work. When it does not, it reports `skipped` with the reason. It writes `.codeman/output.json`: a status, a summary and, when it changed files, a commit message.
3. `apply` filters the changes through the [change policy](../runs/changes.md#change-policy) and commits the rest to the task branch through the Git Data API. It does so even when the agent failed or ran out of time, so no work is lost. Review's changes are discarded.

### Scratch work and progress notes

- So that the commit holds only the work, the agent is told to keep scratch work in a temporary directory outside the working tree, such as one `mktemp -d` creates under `/tmp`. Scratch work includes clones of other repositories, copies of this one, test output, probe scripts and backups.
- Every agent, planning and routing included, is told that outside the working tree the harness allows its tools only `/tmp`, `/var/tmp` and `/dev/shm` ([agent sandbox](../runs/agent.md#the-jail)), so it does not try other paths.
- So that a run cut short still leaves a record, the agents of the stages that commit (all but review) keep a `## Progress` section at the end of the plan as they go. It says what they tried, what failed, what worked and what is left.
- The progress section is committed with the partial work, and the next run starts from it. Progress notes do not change the plan's scope or decisions.
- They work in small, finished steps, each verified before the next, and report `partial` with what is left rather than attempt everything at once.
- Every routed stage writes `.codeman/output.json` early, with `partial` (review: `partial` with what it checked, or `changes` with what it found), and keeps it current. A run cut short, even one the wrap-up could not save, still has an output `apply` can use.
- Every agent is told when its time ends, in UTC, and that Codeman will interrupt it once with a [notice](../runs/agent.md#the-notice) when its time or budget runs low.
- A run that runs out of time or reaches its budget reserve gets a [wrap-up](../runs/agent.md#wrap-up) first: a short part of its session that leaves the work consistent and updates the progress section. Review's wrap-up reports what it found so far.

### Statuses by stage

Each stage may report only some statuses: those its [instructions' contract](stage-instructions.md#the-contract) lists. The built-ins' are:

| Status | Web | Design | Code | Test | Review | Means |
| --- | --- | --- | --- | --- | --- | --- |
| `done` | Yes | Yes | Yes | Yes | Yes | The stage finished. |
| `skipped` | Yes | Yes | Yes | Yes | No | The stage had no work; the reason is required. |
| `partial` | Yes | Yes | Yes | Yes | Yes | More work for another run of the same stage. From review: a review cut short, which found nothing to change so far; its summary says what it checked and what is left. |
| `blocked` | Yes | Yes | Yes | Yes | Yes | It needs a maintainer; the reason is required. |
| `awaiting-workflow` | No | No | Yes | Yes | No | It waits for workflows, which it names; the reason is required. |
| `decisions` | No | Yes | No | No | Yes | The maintainers must choose. |
| `changes` | No | No | No | No | Yes | The work goes back to the `changes` entry, routing in the default pipeline; the reason is required. |

A stage of the repository's own chooses among all of them but `changes`, and always reports `done`, `partial` and `blocked`.

### Outcomes

| Outcome | Next state | What Codeman does |
| --- | --- | --- |
| `done` or `skipped`, but not from review | The next node of the leg | Gives the next node this stage's summary, or reason, as its notes. When code ends, it opens the [pull request](#the-pull-request) as a draft. |
| `done` from review | `codeman:done` | Adds its proposed `.codemanignore` if the repository has none. Opens the pull request if there is none yet, or updates its description. Marks it ready for review, and posts review's report on it. |
| `done` from review, with stages of the repository's own after it | Their node's label | Posts review's report on the pull request, which stays a draft. The last of them to end with `done` or `skipped` does what review's `done` does, but post the report again. |
| `done` from review, while the agent's workflows are still staged | `codeman:awaiting-workflow` | Waits for them to be accepted; the pull request stays a draft. See [on-demand workflows](../runs/changes.md#on-demand-workflows). |
| `changes` from review | The `changes` entry's: `codeman:routing` | Posts the report on the pull request. In the next run, the node whose entry lists `changes` addresses it, with review's report as its notes: the routing agent in the default pipeline. At review's `max-runs`th [run in a row](#runs-in-a-row), the task becomes `codeman:blocked` instead. |
| `decisions` | `codeman:awaiting-decision` | Adds the new decisions after the plan's. When they are answered, the `decisions` entry runs, with review's report if review asked them. |
| `partial`, or out of [time](../runs/agent.md#time-limit) or budget | The same stage | Runs the stage again. At `max-runs` [runs in a row](#runs-in-a-row), the task becomes `codeman:blocked` instead. |
| `partial` from review | `codeman:reviewing` | Keeps review's summary as the notes of its next run, which starts from what it checked. It counts as a run in a row, like any `partial`. A stage whose changes are discarded does the same. |
| `awaiting-workflow` | `codeman:awaiting-workflow` | Waits for the workflows' runs. When they are still staged, the stage records the wait and the route goes on ([on-demand workflows](../runs/changes.md#on-demand-workflows)). A workflow that is neither on the branch nor staged blocks the task. |
| `blocked`, or an invalid result | `codeman:blocked` | Gives the reason. `/codeman continue <guidance>` tries the stage again, and so does accepting the task's staged workflows. |

When the agent reported `blocked`, the run comment also suggests `/codeman replan`. A request the plan does not cover, such as a `fix` that widens the task's scope, needs a revised plan.

<a id="runs-in-a-row-and-review-rounds"></a>

### Runs in a row

Each node counts its runs that did not finish it, in its task record, to stop a task that does not converge. The `max-runs`th in a row blocks the task: with `max-runs: 3`, the third.

| | A node's runs in a row |
| --- | --- |
| Counts | Each run that ends unfinished (`partial` or out of time), from 1, and each `changes` from review, a [review round](../glossary.md#review-round). A run that reports `awaiting-workflow` does not count. |
| Starts over | When the node finishes (`done`, `skipped`, `decisions`); every node's, when review passes, and in the runs that carry out a `fix` or `continue` request |

After a count blocks a task, `/codeman continue <guidance>` grants `max-runs` more. Before the pipeline, review's rounds and its unfinished runs were two counts; now they are one.

### The pull request

- Codeman opens it as a draft when code ends, with `done` or `skipped`, so the repository's CI runs during test and review.
- A route without the code stage opens it when review passes.
- Its title is the issue's title.
- Its description holds `Closes #<issue>`, the plan's summary, and the code stage's commit message as the suggested squash message.
- Repositories without draft pull requests get a regular one.

## Feedback

After the pull request is open, maintainers ask for changes in either of these ways:

- a review that requests changes; its text is the request;
- `/codeman fix <what to change>` in a comment on the pull request or the issue, or in a review's text.

The node whose entry lists `fix` carries out the request: in the default pipeline, the routing agent chooses the routed stages that do.

- Each of them gets the requests and every maintainer review since the last run that handled reviews, with the line comments and their file and line.
- They push to the same branch.
- When the route ends, Codeman updates the pull request's description.

`/codeman replan` also works on the pull request.

A review posted while the task is `codeman:awaiting-decision` waits until the decisions are answered, then counts.

### Handled requests

Codeman records the last comment and review it handled.

- A request is handled once a run for it ends, whatever the outcome, so a failing request does not start run after run.
- When the monthly budget, or the organization's, stopped the run from starting, the request waits for a later run.
