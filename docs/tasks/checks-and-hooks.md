# Checks and hooks

A [pipeline](pipeline.md) can check a task without an LLM, and run the repository's own commands around an agent:

| Tool | What it is | Where it runs |
| --- | --- | --- |
| [Check node](#check-nodes) | A job that calls Codeman's `check.yml`: `merge`, `ci` or `run` | Its own jobs, with no secret |
| [`when`](#when) | An input of every node: the node works only when it holds | The node's `start` job |
| [`resolve-conflicts`](#resolve-conflicts) | A stage Codeman publishes, which commits a real merge of the default branch | A stage node |
| [Hooks](#hooks) | `before` and `after` commands of a stage node | The agent's jail, as the agent |

Codeman enforces what is its own, and teaches the rest ([security](#what-codeman-enforces-and-what-it-teaches)). A repository command is the repository's code: it always runs in the agent's jail, and its output is untrusted text, quoted and cut wherever it goes.

## Check nodes

```yaml
  merge-check:
    needs: route
    uses: codenergy-dev/codeman/.github/workflows/check.yml@<codeman-commit-sha>
    permissions:
      contents: read
      actions: write
      pull-requests: read
      checks: read
      statuses: read
      id-token: write
    with:
      task: ${{ inputs.task }}
      check: merge
```

A check is no stage: it is not in the task's record, not in a leg, and not routed. Legs pass through it, as through a job of the repository's own.

- **When it works.** In every run whose leg reaches it: its `start` job finds the task's [claim](../runs/runs-and-jobs.md#claims) held by this run, with a leg that has not ended, and its `when` holds. It is idle otherwise: `status: idle`, `result: {}`.
- **No admission.** A check runs no LLM, so it needs no seat on a profile.
- **It gates the nodes after it.** Each node that needs it waits for it, and reads its outputs in its `when`.

### Inputs

| Input | Required | Holds |
| --- | --- | --- |
| `task` | Yes | `${{ inputs.task }}`, as for a stage node |
| `check` | Yes | `merge`, `ci` or `run` |
| `when` | No | See [`when`](#when) |
| `run` | For `run` | The command, run by `bash -c` |
| `timeout-minutes` | No | A `run` check's limit, from 1 to 60; 10 by default |
| `wait-minutes` | No | How long a `ci` check polls pending checks, from 0 to 60; 10 by default |
| `runner` | No | A `run` check's runner, `ubuntu-26.04` by default; it must hold the [jail](../runs/agent.md#what-the-runner-needs) |

### Outputs

| Output | Holds |
| --- | --- |
| `status` | `passed`, `failed`, `waiting` (`ci` only), or `idle` |
| `result` | JSON: what the check found, as below |

A task branch that does not exist yet passes every check, with `result: {"branch": false}`.

### The checks

| Check | Passes when | `result` |
| --- | --- | --- |
| `merge` | The task branch merges into the default branch without conflicts | `conflicts`, `paths` (at most 100), `source` (`pull-request` or `merge-tree`), `base`, `head` |
| `ci` | No check of the pull request's head is pending or failed; or there is no pull request | `head`, `pending`, `failed`, `passed` (names, at most 50 each); `pullRequest: false` without one |
| `run` | The command exits with 0 within its limit | `head`, `exit-code`, `timed-out`, `output` (its last 4000 characters) |

- **`merge`** uses the pull request's mergeability when GitHub knows it ([pull requests](../web/github/rest-api-endpoints-for-pull-requests.md)). Without a pull request, or while GitHub computes it, it runs `git merge-tree --write-tree`, which merges without a working tree or an index ([git-merge-tree](../web/git/git-documentation-git-merge-tree-adoc-at-566b699.md)). It also lists the paths of a conflict GitHub found.
- **`ci`** reads the head's check runs and commit statuses ([check runs](../web/github/rest-api-endpoints-for-check-runs.md), [commit statuses](../web/github/rest-api-endpoints-for-commit-statuses.md)). A check run that concluded `failure`, `timed_out`, `cancelled` or `action_required`, or a status `failure` or `error`, fails it. While any is pending, it polls every 30 seconds for up to `wait-minutes`. A head with no check yet is polled for one minute, then passes.
- **`run`** checks out the task branch's head without persisting credentials, copies it to the agent's working copy, and runs the command there, in the jail, as the agent, with the agent's environment.

### What a check does to the flow

| Status | The flow |
| --- | --- |
| `passed` | Goes on |
| `failed` | Goes on. The pipeline decides with `when` on the nodes after it |
| `waiting` | Stops: the check's `stop` job ends the claim, so the nodes not started yet are idle. No run starts, unless another run wanted the task meanwhile. A later run resumes the task, and the check runs again |

> [!NOTE]
> A failed check never stops the flow by itself: stopping a task needs its record and labels written, which needs the App's key, and `when` already decides. CI may stay pending for long, so a waiting check starts no run that would only poll it: the schedule, a comment or another task's run resumes the task.

## `when`

Every node of Codeman takes `when`, which GitHub evaluates before the node starts:

```yaml
      when: ${{ fromJSON(needs.merge-check.outputs.result).conflicts }}
```

- GitHub casts the value to a string ([expressions](../web/github/evaluate-expressions-in-workflows-and-actions.md#functions)): `false`, `0`, `null`'s empty string and an empty value are false. Left out, it is `true`.
- A node whose `when` is false is idle in this run, and keeps its recorded outputs.
- **A due node is skipped.** When it is the node due next, the next node of its leg becomes due, and is admitted on demand. When none is left, its `start` ends the claim; the next run starts only when another run wanted the task.
- **The record does not change.** The next node's `apply` moves it on. A node skipped at the end of its leg stays due: the next run finds it there, and evaluates its `when` again.
- `select` refuses `when` on a node that lists an `entry`: a skip would lose the trigger that starts its leg. Put it on a node after the entry.

> [!WARNING]
> A `when` on review can hold a task at review for as long as it is false, run after run, with no message on the panel: the run's graph shows why.

## `resolve-conflicts`

A stage Codeman publishes in [`stages/resolve-conflicts.md`](../../stages/resolve-conflicts.md). A pipeline places it, usually after the route and a merge check, with a `when`, as the [template](../../templates/codeman-task.yml) does.

- It is no [team's](teams.md#members) member: the team's replay cannot recreate its merge with the default branch.
- It is unrouted: the route never drops it from a leg, and its `when` decides.
- A repository's `.codeman/stages/resolve-conflicts.md`, or a node's `instructions`, may change its text, and narrow its contract, as for a built-in ([stage instructions](stage-instructions.md)).

### How the merge is made

```mermaid
sequenceDiagram
  participant A as agent job (Codeman)
  participant J as agent (jail)
  participant P as apply
  A->>A: git merge --no-commit origin/<default> in the trusted checkout
  A->>J: copies the merged working copy, then resets the checkout
  J->>J: resolves the conflicts, commits nothing
  A->>A: lists the changes; marks those equal to the default branch's head
  A->>P: manifest: base, parent, conflicts, markers
  P->>P: checks, then commits with parents [base, parent]
```

1. **Codeman starts the merge**, not the agent, so it knows which commit is merged. Git runs with no system or global configuration, and no hooks: no merge driver, filter or hook the repository's content could name runs ([gitattributes](../web/git/git-documentation-gitattributes-adoc-at-566b699.md), [git-config](../web/git/git-documentation-git-config-adoc-at-566b699.md), [githooks](../web/git/git-documentation-githooks-adoc-at-566b699.md)).
2. **The agent resolves.** Its task file names the merged commit and the conflicted paths. The fix pass tells it which still hold conflict markers.
3. **`apply` commits a merge**, through the Git Data API, with two parents: the task branch's head the job started from, and the default branch's head it merged ([Git commits](../web/github/rest-api-endpoints-for-git-commits.md)).

`apply` refuses the merge, and the run ends `blocked` with the reason, when:

- the second parent is not a commit of the default branch, or the merge did not start from the head the job checked out;
- a conflicted path still holds a marker;
- a resolution changes a path the stage may not change: a merge with a path dropped would be wrong;
- a path under `.github/workflows/` changes: updating one needs the App's `workflows` permission, which `apply` does not hold. Merge by hand.

A merge is committed only when the agent reports `done`: never half-resolved. With nothing to merge, the agent reports `skipped`. A branch that moved during the run is not merged on its new head: the next run starts again.

## Hooks

```yaml
  code:
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    with:
      task: ${{ inputs.task }}
      stage: code
      before: npm ci
      after: |
        npm run lint
        npm test
      after-attempts: 2
```

| Input | Default | Holds |
| --- | --- | --- |
| `before` | none | Commands, one per line, run before the agent's first session |
| `after` | none | Commands, one per line, run after each of the agent's sessions that ends with time left |
| `after-attempts` | 2 | The most fix passes the `after` hooks' failures start, from 0 to 5 |
| `hook-minutes` | 10 | Each hook's time limit, from 1 to 60 |

- **Where they run.** By `bash -c`, in the agent's jail, as the agent's user, in its working copy, with its environment and PATH: the tools the [setup action](../runs/agent.md#the-repositorys-setup-action) installed, and none of the job's secrets. What they leave running is killed when they end.
- **Their time** comes out of the agent's minutes, so the job keeps its timeout. A hook starts only with at least 30 seconds of the agent's time left, and two minutes for a fix pass.
- **`before`.** Their exit codes and the end of their output go into the agent's task file. A failure does not stop the agent.
- **`after`.** Their failures go back to the agent through the [fix pass](../runs/agent.md#the-fix-pass), with the other problems, while they fail, up to `after-attempts` passes. A fix pass for the output or the changes alone stays one. They also run after the last pass, so the run comment shows how they ended.
- **Their changes** are the agent's: collected and checked as such.
- **`select` refuses `after`** on a node whose stage commits nothing, such as review: the fix pass could change nothing.
- At most 10 commands per phase.

### Their output

The output is the repository's code's, so untrusted:

| Where | What |
| --- | --- |
| The log | Every line, prefixed, as the agent's |
| The task file and the fix pass | The exit code, and the last 4000 characters in a fence longer than any backtick run in them, marked as data |
| The run comment, under "Repository commands" | Each command made inert, how it ended, its time, and a failure's last 1000 characters in a code block |

## What Codeman enforces, and what it teaches

| Codeman enforces | The maintainer answers for |
| --- | --- |
| Hooks and `run` checks run only in the jail, as the agent, never next to a secret | What the commands do inside the jail: they can change the agent's working copy, and reach the network |
| A `run` check's job holds no secret and no OIDC token, and its checkout persists no credentials | A `run` check's `runner`, as the agent's ([what the runner needs](../runs/agent.md#what-the-runner-needs)) |
| `merge` and `ci` checks read with read permissions only; `merge` runs git with no hooks and no outside configuration | Jobs of their own that read a check's outputs, with their own permissions |
| Output is cut and quoted as untrusted wherever it goes | Writing `when` expressions that do what they mean |
| A merge commit's second parent is a commit of the default branch, with no marker left | Reviewing the merge's resolution, as any change |

See [risks](../security/risks.md).
