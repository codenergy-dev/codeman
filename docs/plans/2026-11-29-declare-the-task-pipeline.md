---
status: in progress
created_at: 2026-11-29T22:29:00-03:00
updated_at: 2026-12-04T14:45:00-03:00
commit: ffdf40f
---

# Declare the task pipeline

## Goal

A repository draws how Codeman works on its tasks as an ordinary GitHub Actions workflow, `codeman-task.yml`: its pipeline. Each job is a node the maintainer chose: a stage, a team of stages, a check, or a job of their own. GitHub draws the graph while it runs. Codeman's own machinery (keys, the agent's jail, budgets, claims, the next run) sits inside reusable workflows that Codeman publishes. The pipeline shows only what a maintainer decides.

This is the umbrella plan. It records the design and its decisions. The work is done in the child plans listed under [Child plans](#child-plans), one branch each.

## Context

- **The flow is code today.** The stages and their order are in `src/stages.ts`, which task moves next is in `chooseTask` (`src/tasks.ts`), and the prompts are in `src/prompt.ts`. Each workflow run takes a task one stage further ([runs and jobs](../runs/runs-and-jobs.md), [stages](../tasks/stages.md)).
- **The templates carry Codeman's machinery.** `templates/codeman.yml` and `templates/codeman-task.yml` hold every job, its permissions and its secrets. Each job checks out Codeman at the commit in the `CODEMAN_COMMIT_SHA` variable, and checks that the commit is on Codeman's `main`.
- **The maintainer wants configuration as code, not a black box** (2026-11-29). They also want the graph GitHub draws to show their design.
- Only the maintainer uses Codeman, so breaking changes are acceptable.

### Facts this design relies on

| Fact | Source |
| --- | --- |
| `uses:` takes no expressions, so a called workflow's ref is literal | [Reuse workflows](../web/github/reuse-workflows.md) |
| At most 10 levels of nested workflows, and 50 unique reusable workflows per run | [Reusing workflow configurations](../web/github/reusing-workflow-configurations.md#limitations-of-reusable-workflows) |
| A private caller may use public reusable workflows. Across organizations without an enterprise, only public ones | [Access to reusable workflows](../web/github/reusing-workflow-configurations.md#access-to-reusable-workflows) |
| `secrets: inherit` works only within one organization or enterprise | [Reuse workflows](../web/github/reuse-workflows.md) |
| YAML anchors and aliases are supported | [YAML anchors and aliases](../web/github/reusing-workflow-configurations.md#yaml-anchors-and-aliases) |
| A called workflow sees the caller repository's variables | [Variables reference](../web/github/variables-reference.md) |
| OIDC tokens of a called workflow's jobs carry `job_workflow_ref` and `job_workflow_sha` | [OpenID Connect reference](../web/github/openid-connect-reference.md), [OIDC with reusable workflows](../web/github/using-openid-connect-with-reusable-workflows.md) |
| A job learns its own workflow's commit and repository from `job.workflow_sha` and `job.workflow_repository`. `on.workflow_call.outputs.<id>.value` may read `github`, `jobs`, `vars` and `inputs` | GitHub's contexts reference, fetched 2026-11-30. The first child plan saves it to `docs/web/` |

## Design

### The files a repository has

| File | Holds | Shared across repositories |
| --- | --- | --- |
| `.github/workflows/codeman.yml` | The triggers, `select` (a call to Codeman's `select.yml`) and the matrix that calls the pipeline once per task | No. GitHub runs only a repository's own workflows for its events. It stays small and identical |
| `.github/workflows/codeman-task.yml`, the pipeline | The nodes, and any job of the maintainer's own | Yes. `codeman.yml` may call a pipeline in another repository, pinned by SHA. A repository overrides it by calling its own file |
| `.codeman/settings.yml` | Settings, as today | Through `CODEMAN_SETTINGS`, as today |
| `.codeman/stages/<name>.md` | A stage's instructions and contract: built-ins overridden, extended or new | Through explicit references |

### Codeman's reusable workflows

They live in `codenergy-dev/codeman/.github/workflows/`, and a pipeline pins them by full commit SHA:

| Workflow | A node of kind | Inside |
| --- | --- | --- |
| `select.yml` | Called by `codeman.yml` | `forward-review`, `select`, `dispatch` |
| `stage.yml` | One stage | The jobs of today's `codeman-task.yml` for one stage: key, agent, close, apply, release, next run |
| `team.yml` | Several stages at once | Reserved in the interface; built in its own plan |
| `check.yml` | A check without an LLM | The check's job, with no secrets unless the check needs one |

### What Codeman enforces, and what it teaches

Codeman is strict only about its own machinery. It teaches the rest, and the maintainer answers for it.

| Codeman enforces | Codeman teaches and warns |
| --- | --- |
| The agent job never holds the App key, the management key, the GPU keys or an OIDC token | Pin `uses:` to full SHAs. Codeman warns when its `job_workflow_ref` is a tag or branch |
| The jail, the change policy, strict output validation | Never give Codeman's secrets to other actions or workflows |
| Each job of its workflows runs a commit of Codeman's `main`, from `job.workflow_sha` and `job.workflow_repository` | Never check out the task branch and run its code in a job with secrets |
| One Codeman commit per run: a run whose nodes pin different commits stops with a clear error | Give your own jobs minimal `permissions` |
| The backend admits only tokens whose `job_workflow_ref` is Codeman's own workflow | A shared public pipeline is readable by anyone |
| Each trigger has exactly one entry node in the pipeline | A pipeline pinned to a branch can be changed by anyone who can push to it |

### How a run goes through the pipeline

1. `select` reads `codeman-task.yml` from the default branch, and validates its nodes and entries.
2. For each task it picks, `select` sets the **resume point**:
   - for a trigger (new task, `replan`, answered decisions, `fix`, review's `changes`), the node whose `entry` lists that trigger;
   - otherwise the node that stopped (`partial`, `continue`, accepted workflows).
3. **Idle nodes.** Nodes before the resume point are idle. They pass green, start no runner when GitHub allows it, and give their recorded outputs. Checks run on every run.
4. The resume point and the nodes after it work, until a node stops the flow: a gate, `blocked`, `partial`, `changes` or done. Nodes after a stop are idle.
5. The node that stops the flow, or the last one, ends the claim. It starts the next run when the task moved.

Every node has two outputs:

- `status`: this run's status, or `idle`.
- `result`: a JSON object with the node's recorded outputs.

### Entries

A node lists the triggers that start the pipeline at it, with `with.entry`.

```yaml
  plan:
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<sha>
    with:
      task: ${{ inputs.task }}
      stage: plan
      entry: new replan
  route:
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<sha>
    with:
      task: ${{ inputs.task }}
      stage: route
      entry: decisions fix changes
```

A pipeline without a router puts `decisions fix changes` on its first stage after the plan.

### Instructions

- Codeman ships its stages as Markdown in its repository: `stages/<name>.md`, each with a front matter contract (`changes`, `statuses`, `outputs`).
- A repository's `.codeman/stages/<name>.md` overrides the built-in of that name, by convention. `instructions:` names another file explicitly.
- `extends: codeman/<name>` adds to a built-in instead of replacing it.
- New stage names are new stages. Profiles' `stages` conditions accept them.
- Some parts stay injected and cannot be overridden:
  - the rules, untrusted input and the jail's paths;
  - the clock and the notice;
  - the output shape derived from the contract, the limits and the progress notes.
- The contract fields that wire Codeman's machinery cannot change: the plan's decisions, the route's choice, review's `changes` and `decisions`. Stages choose among Codeman's statuses, and cannot invent new ones.
- The log and the status panel say where each stage's instructions came from.

### Routing

- The route chooses among the routed nodes of the pipeline that `select` read, so it needs no `choose-from`.
- A routed node the route did not choose is idle.
- A team node filters its `stages` by the route. A pipeline may instead pass `${{ needs.route.outputs.stages }}` to a single team.

## Decisions

The responsible person answered them in conversation on 2026-11-29 and 2026-11-30.

1. **The pipeline is a literal GitHub Actions workflow**, not a file of Codeman's own. Codeman's machinery moves into reusable workflows that Codeman publishes. **Answer:** as recommended, for the graph GitHub draws.
2. **`CODEMAN_COMMIT_SHA` is dropped.** The maintainer pins Codeman's commit in each `uses:` line. Codeman checks, from `job.workflow_sha`, that it is a commit of its `main`. **Answer:** approved.
3. **Security balance.** Codeman restricts its own machinery, and teaches and warns about the rest. **Answer:** approved ("great powers, great responsibilities").
4. **Instructions as Markdown.** Built-ins are published by Codeman. Repositories override by convention or `instructions:`, `extends` adds to a built-in, and custom stages are allowed. **Answer:** approved.
5. **Entries.** `with.entry` declares them, and `select` reads `codeman-task.yml` to validate them and to know the graph. The in-house YAML reader grows to read it: anchors, aliases, flow sequences, block scalars as far as workflows need. Codeman adds no YAML dependency. **Answer:** approved.
6. **Tasks in flight.** They are replanned or relabeled by hand. The record is not migrated. **Answer:** approved.
7. **Team mode.** Its interface is reserved now and it gets its own plan, built after the pipeline is validated on real repositories. Its decisions are already answered (2026-11-30):
   - **Where the agents run:** one job and N harnesses, each in its own worktree and jail.
   - **Keys and time:** one key and one reservation per agent. `agent-minutes` is the ceiling for all of them, counted from the first agent that starts.
   - **The merge agent:** it integrates the others' commits with `git merge`, keeps them intact, and commits only to resolve conflicts. `apply` keeps the commits.
   - **The chat:** a local MCP written in-house. Every agent takes part, the merge agent included.
   - **Status per member:** a member that asks for decisions stops, and the others go on. A `partial` member resumes in a later run.
8. **Validation.** Unit tests, the e2e simulator extended to the new structure, and test repositories in both organizations for what only real GitHub shows. The maintainer runs the full e2e suite on GitHub Actions. **Answer:** approved.
9. **The agent's tools.** With the `agent` job in Codeman's workflow, a repository can no longer add setup steps to it. **Answer (2026-11-30):** only a hook, in plan 1, and no `tools:` shortcut, now or in plan 4. `task.yml` takes an optional `setup` input: the folder of a composite action of the repository's own. The `agent` job checks it out from the default branch, never the task branch, runs it before the jail as the runner's user, as the steps of version 5 did, and Codeman drops the agent's changes to its folder whatever `.codemanignore` says. What it runs is the maintainer's responsibility: tools only, never the repository's code.
10. **The agent's runner.** Codeman's workflows fix `runs-on`. **Answer (2026-11-30):** an optional `runner` input of `task.yml`, `ubuntu-26.04` by default, for the `agent` job only; the jobs that hold keys stay on `ubuntu-26.04`. The `agent` job first checks that the runner holds the jail, and fails early naming what is missing. The risks of self-hosted and persistent runners are the maintainer's responsibility, and documented.
11. **Several stages per run, and profiles.** A run that goes from one node to the next may reach a stage that another profile serves. **Answer (2026-12-01):** admit each node on demand. Each node resolves its own stage's profile when it is about to work, through the same admission rules as `select`'s batches: it joins a live pod of its key with a free seat, takes a new seat when `concurrency` allows and its profile serves a count of 1, or falls back to the next profile; otherwise the leg stops there, and the next run resumes the task at that node. See the [plan to run several stages per run](2026-11-30-run-several-stages-per-run.md). Pre-warming the next node's pod while the previous one works is a suggested improvement, which needs review and its own plan.

## Child plans

Each plan has its own branch, cut from the previous one, since each builds on the last. Each records its own steps and any decision the umbrella plan left open.

| # | Plan | Branch | Delivers |
| --- | --- | --- | --- |
| 1 | [Run Codeman's jobs from its own workflows](2026-11-30-run-codemans-jobs-from-its-own-workflows.md) | `features/run-codemans-jobs-from-its-own-workflows` | Today's jobs in `select.yml` and a stage workflow, pinned by SHA. Thin templates. `CODEMAN_COMMIT_SHA` dropped. The backend's condition on `job_workflow_ref`. Behavior otherwise unchanged |
| 2a | [Run the task pipeline](2026-11-30-run-the-task-pipeline.md) | `features/run-the-task-pipeline` | `select` reads the pipeline. Nodes, entries, idle nodes, the resume point, the record per node, one node per run. The default pipeline reproduces today's flow |
| 2b | [Run several stages per run](2026-11-30-run-several-stages-per-run.md) | `features/run-several-stages-per-run` | The nodes after the resume point work in the same run, each admitted on demand (decision 11); the claim records the leg, and its last node ends it |
| 3 | [Stage instructions as Markdown](2026-12-01-stage-instructions-as-markdown.md) | `features/stage-instructions-as-markdown` | Built-ins in `stages/*.md`, overrides, `extends`, custom stages with declared outputs, changes, statuses and labels |
| 4 | [Checks around the agent](2026-12-01-checks-around-the-agent.md) | `features/checks-around-the-agent` | `check.yml` (merge, CI), before and after hooks in the jail that feed the fix pass. No `tools:`: the agent's tools come from the setup hook of plan 1 (decision 9) |
| 5 | [Team mode](2026-12-02-team-mode.md) | `features/team-mode`, built before validation: the maintainer chose to build it first, on 2026-12-04 | Several stages at once, in one job |

## Out of scope

- Team mode's implementation ([decision 7](#decisions)), beyond reserving its interface.
- Pre-warming the next node's pod while the previous one works: a suggested improvement, which needs review and its own plan (decision 11).
- A mode in which Codeman fakes a task. Test repositories with cheap models replace it.
- Pipelines whose nodes call actions of third parties for Codeman's own steps.
