# Teams

A **team** is one node of the [pipeline](pipeline.md) that runs several stages at once. Each stage is run by its own agent, called a **member**. A **merge agent** integrates the members' commits as they land, and a **chat** lets all of them coordinate. Use a team when work can progress side by side, such as a screen and the logic behind it, instead of one stage waiting for the other.

This page says how to declare a team, how a team's run goes, and what lands on the task branch.

## Declaring a team

A team is a job that calls Codeman's `team.yml`, pinned to [Codeman's commit](../runs/runs-and-jobs.md#codemans-commit), as a stage node calls `stage.yml`:

```yaml
  build:
    needs: route
    uses: codenergy-dev/codeman/.github/workflows/team.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      team: build
      stages: design code
    secrets: *codeman
```

The [template](../../templates/codeman-task.yml) runs one by default: `build`, a [dynamic team](#dynamic-teams) between the conflicts' resolution and docs ([the default pipeline](pipeline.md#the-default-pipeline)).

### Inputs

| Input | Required | Holds |
| --- | --- | --- |
| `task` | Yes | The task's context from `select`. Pass `${{ inputs.task }}` as it is. |
| `team` | Yes | The team's name: lowercase letters, digits and hyphens, unique among the pipeline's nodes and stages. Its label is `codeman:<team>`. |
| `stages` | Yes | The members, separated by spaces, or `${{ needs.route.outputs.stages }}` for a [dynamic team](#dynamic-teams). |
| `entry`, `when`, `setup`, `runner` | No | As on a [stage node](pipeline.md#inputs). |

A team takes no `instructions`, `changes`, `before` or `after`. Each member reads its own stage's [instructions](stage-instructions.md): `.codeman/stages/<stage>.md`, else Codeman's built-in. Hooks run around single stages only.

Its outputs are a stage node's, `status` and `result`. `result` holds `{ report, members: { <stage>: { status, report, ...declared outputs } } }`.

### Members

Every stage that commits its work may be a member: `web`, `design`, `code`, `test`, [`docs`](docs-stage.md), the [media stages](media-stages.md), [`assets`](assets-stage.md), and the repository's own stages. `select` refuses a team when:

| Rule | Why |
| --- | --- |
| It lists no stage | A team runs at least one member, besides its merge agent |
| It lists a stage twice | Each member is one agent |
| A member is `plan` | The plan stage starts the task, and every member works from its plan |
| A member is `route` | The route chooses the stages that run, a team's members among them |
| A member is `review` | Review has the last word, after every member's work |
| A member is `merge` | Every team already runs it, as its [merge agent](#the-merge-agent) |
| A member is `resolve-conflicts` | It commits a merge of the default branch, which the team's [replay](#what-lands-on-the-task-branch) cannot recreate: give it a node of its own |
| A member is `preview` | It presents the work after review, and a team comes before review: give it a node of its own |
| A member commits nothing, as a stage with `changes: none` | Members commit their work |
| A member has a node of its own, or is in another team | A stage is one node, or one team's member |
| Its name is one of Codeman's stages, or another node's | A node's name is its own |

A member works at the same time as the others. A `docs` member, for one, checks the documentation while the code is written: a `docs` node after the team sees their finished work instead.

### Dynamic teams

`stages: ${{ needs.route.outputs.stages }}` runs the stages the route chose. Its possible members are `web`, `design`, `image`, `video`, `audio`, `model-3d`, `assets`, `code` and `test`: the [routed](../glossary.md#routed-stage) stages Codeman publishes, but review, that have no node of their own and are in no other team. The route's prompt lists them, each with its `description`.

- A route node must come before it, and only one team of a pipeline may be dynamic.
- Make the team need the route directly, as the template does, beside any other node it follows: a job reads the outputs of the jobs its own `needs` lists, not those of their dependencies ([the `needs` context](../web/github/contexts-reference.md#needs-context)).
- A route node's `stages` output holds its choice, separated by spaces. When it is empty, as in a run that started after the route, the team takes the route's choice from the task's record.
- A routed stage of the repository's own is no possible member: list it in a fixed team, or give it a node.
- When the route chooses none of its members, the team is idle in that leg, and so is its merge agent.
- When the route's result cannot be used, the task blocks, and the team is idle: no member and no merge agent works ([when its result cannot be used](stages.md#when-its-result-cannot-be-used)).

## How a team runs

`team.yml` holds a stage node's jobs: `start`, `open-key`, `agent`, `close-key`, `apply`, `release` and `next-run` ([jobs](../runs/runs-and-jobs.md#jobs)). The `agent` job runs every agent at once.

```mermaid
flowchart LR
  subgraph job["the agent job"]
    M1["member: design<br/>own user, jail, copy"] -- commit --> I[("integration branch<br/>Codeman's own repository")]
    M2["member: code<br/>own user, jail, copy"] -- commit --> I
    MA["merge agent"] -- resolves conflicts --> I
    C{{"chat"}} --- M1 & M2 & MA
  end
  I --> A["apply: replays every commit<br/>on the task branch"]
```

1. **Which members work.** The members the route chose, when the leg was routed; else every member. A member that ended `done` or `skipped` in the team's current round does not work again until the round ends. The round ends when the team hands the task over, or when a maintainer's request starts every node over.
2. **Admission.** `start` admits the merge agent, then each member, each with its stage's profile ([seats, keys and time](#seats-keys-and-time)).
3. **Working.** Each agent runs as its own user, `codeman-member-1` to `codeman-member-N` and `codeman-merge`, in its own working copy and [jail](../runs/agent.md#the-jail). A member can read the integration branch, read-only, at `/run/codeman-team/jail/integration`, and nothing of the other members.
4. **Integrating.** When a member's session ends, Codeman commits its changes as one commit, with its output's `commitMessage`, and merges it into the integration branch with `git merge`. A fast-forward or git's own merge commit keeps the member's commit intact.
5. **Conflicts.** Codeman leaves the integration branch mid-merge and tells the merge agent through the chat. The merge agent writes each conflicted path, resolved, in its own working copy, and calls `team_resolve`. Codeman checks that no conflict marker is left, and commits the merge with both parents and the merge agent's message. One conflict at a time; later members wait in line.
6. **The end.** Once every member has ended and no conflict is pending, Codeman tells the merge agent, which writes its output. A conflict still pending at the deadline is dropped: that member's work is redone in a later run.
7. **Applying.** `apply` [replays](#what-lands-on-the-task-branch) the integration branch on the task branch, and records each member's status.

### The merge agent

The merge agent is the built-in stage [`stages/merge.md`](../../stages/merge.md). A repository may override or extend it as any stage, with `.codeman/stages/merge.md`, and give it a profile through `profiles[].stages` ([stage instructions](stage-instructions.md)). It does not write the members' work: it answers their questions on how their work fits together, and resolves conflicts. `select` refuses a node of its own for it.

### The chat

The chat is a local MCP server of Codeman's, outside every jail. Each agent's OpenCode starts a bridge, `/opt/codeman/node /opt/codeman/mcp-bridge.mjs`, which copies its standard input and output to the agent's own Unix socket, bind-mounted in its jail at `/run/codeman-team/jail/chat.sock`. The directory of every agent's socket is hidden in each jail. The server knows the speaker from the socket a message came through.

An agent whose stage a generator serves also gets the [generator tools](generator-tools.md), another server through its own socket: OpenCode starts both.

| Tool | Does |
| --- | --- |
| `team_post` | Sends a message to every other agent |
| `team_read` | Returns the messages and Codeman's events not read yet |
| `team_wait` | The same, waiting up to two minutes for one |
| `team_status` | The members, their state and briefs, and the integration branch's head |
| `team_resolve` | The merge agent only: commits the pending conflict's resolution |

- A message is at most 4,000 characters, without control characters, and each agent posts at most 200 per run.
- Other agents' messages reach an agent in a fence longer than any backtick run they hold, marked as untrusted text from that agent. Codeman's events are marked as Codeman's.

> [!IMPORTANT]
> A member's messages are untrusted text for the others, as the issue's text is. The chat gives no agent a way to act on another's files: it only relays text.

### Media members

A [media stage](media-stages.md) or [`assets`](assets-stage.md) works in a team as it does in a node of its own:

- **Its tools.** It gets its stage's [generator tools](generator-tools.md) beside the chat: on its group's pod, on a [tool's pod](../inference/pods.md#a-tools-pod), or on OpenRouter.
- **Requests.** The other members ask it for files through the chat, and it tells each where its files are as soon as they exist. A member reads them on the integration branch once they are merged.
- **Without its tools,** its agent runs all the same, and makes its files by other means. The job's log has a warning, and so does the member's section of the run comment ([without its tools](media-stages.md#without-its-tools)).
- **Its files** show in its section of the run comment, as a single node's do ([how the issue shows its files](media-stages.md#how-the-issue-shows-its-files)).
- **Its limits.** The replay checks its commit against its own stage's contract: its formats, `max-file-bytes` and `max-bytes`.

### Seats, keys and time

A team runs as many members as its `stages` list. The runner's CPU and memory, which their harnesses share, and the profiles that serve them are yours to size.

`concurrency` counts instances, never agents: it brakes how fast a profile uses tokens and GPU time ([concurrency](../settings/profiles.md#concurrency)).

- **On a pod**, a task holds one seat, however many of its agents the pod serves. The agents whose stages resolve to the same profile join the same pod: the first takes a seat, a new pod within `concurrency` if needed, and the others join it. A pod where the task already holds a seat, such as one it kept, is joined without another.
- **On OpenRouter and Serverless**, `concurrency` counts the tasks with an open run of the profile, so a team counts once, however many agents it runs.
- **Members on different profiles** take a seat of each profile, and each profile counts the task once.
- **Profiles by the team's size.** Every agent is resolved with the team's count: the members that work in the round, plus the merge agent. A profile's `min-stages` and `max-stages` test it, so a larger team can take a larger GPU. A team that no settings serve at its count does not start, and the next run blocks the task ([by team size](../settings/profiles.md#by-team-size)).
- **A member without a seat** waits for a later run, and the others work. Without a seat or a key for the merge agent, the team does not start: its leg stops, as a node's does.
- **Keys.** Each agent gets its own key, or its own run on the pod's gateway, and its own budget reservation. They open in order, the merge agent first, each with a limit of what remains of the task's budget divided by the agents still to open ([budget](../budget/budget.md)). On a pod, each agent's run pays its own requests' processing, and the task's part of the pod's idle time is split among its agents' open runs ([splitting](../inference/pods.md#splitting)). The run comment gives each agent's figures in its section.
- **Time.** `agent-minutes` is one deadline for every agent, counted from the first agent's start. Each member gets its notice, wrap-up and fix pass as a single agent does ([the agent](../runs/agent.md)).

#### Calibrating a pod for a team

A team's agents send their requests to one pod at once. The pod's [parallel requests](../settings/pod-engines.md#parallel-requests) still come from the tasks its profile serves, and each request keeps the whole context: Codeman divides neither among the agents. Requests beyond the parallel ones wait in the gateway's queue, which costs nothing but time ([the queue](../inference/self-hosted.md#the-queue)): the run comment gives each agent's waiting time, to calibrate with.

To serve the agents side by side, trade context for parallel requests in the profile's engine block. A GPU's K/V cache holds about the parallel requests times the context, beside the model ([Ollama's memory](../settings/ollama.md#memory), [vLLM's](../settings/vllm.md#memory)):

```yaml
profiles:
  - name: team-gpu
    stages: [merge, design, code]
    provider: runpod-pod
    gpu: NVIDIA RTX A6000
    model: qwen3-coder:30b
    concurrency: 1           # one pod for the task's three agents
    ollama:
      num-parallel: 3        # the merge agent and two members, side by side
      context-length: 65536  # a third of the context one request alone could have
```

With vLLM, set `max-num-seqs` and `max-model-len` the same way. Fewer parallel requests keep a larger context, and the agents then take turns at the engine.

#### One pod for the team and its generators

A [group](../settings/profiles.md#groups) puts the team's language model and its generators on one pod. Here a single pod serves every agent of a team of `design`, `image`, `assets` and `code`, and the image and speech tools:

```yaml
profiles:
  - name: crew               # every agent of the team, the merge agent included
    stages: [merge, design, image, assets, code]
    provider: runpod-pod
    gpu: NVIDIA RTX PRO 6000 Blackwell Server Edition
    model: qwen3-coder:30b
    group: studio
    concurrency: 1           # one pod for the task's five agents
    ollama:
      num-parallel: 5        # the merge agent and four members, side by side
      context-length: 65536
  - name: painter            # the image tool of design, image and assets, on the same pod
    stages: [design, image, assets]
    model: black-forest-labs/FLUX.2-klein-4B
    group: studio
  - name: narrator           # the speech tool of assets, on the same pod
    stages: [assets]
    model: openbmb/VoxCPM2
    group: studio
```

- **One seat:** the task holds one seat of the pod for its five agents and their tools ([a group's pod](../inference/pods.md#a-groups-pod)).
- **Downloads:** the pod downloads FLUX.2 klein and VoxCPM2 once, when the first run whose tools may use them opens, in the background ([the third stage](../inference/pods.md#the-third-stage)). A tool's call waits for its generator until then.
- **Coexist or swap:** `open-key` decides it before the pod, from the GPU's memory, the model, its context and the generators' needs.

#### What a shared pod costs the team

Codeman does not refuse these configurations. Their side effects are the maintainer's to choose:

| On the pod | Side effect |
| --- | --- |
| The services swap | While a generation runs, the language model is unloaded: every agent on the pod, the whole team's, waits for the job and the model's reload, within `agent-minutes` ([swapping](../inference/pods.md#swapping)). A swap pod takes one task at a time |
| The services coexist | Generations run beside the model, which keeps less of the GPU for its K/V cache: less context or fewer parallel requests ([side by side](../inference/pods.md#side-by-side)) |
| Several members generate | One job runs at a time on a pod: the others wait in its queue ([the supervisor](../inference/pods.md#the-supervisor)) |
| More agents than parallel requests | Their requests wait in the gateway's queue ([the queue](../inference/self-hosted.md#the-queue)) |
| A generator's first use | Its download, while the tool's call waits |

Time in a queue costs nothing. A generation is a request of its agent's run, and the model's reload after it is idle time ([splitting](../inference/pods.md#splitting)). To keep the team's model serving, put the generators on a [tool's pod](../inference/pods.md#a-tools-pod), outside the group, at the price of a second pod.

## What lands on the task branch

`apply` recreates each commit of the integration branch on the task branch through GitHub's Git Data API, oldest first, merges included, then moves the branch once. Nothing is squashed. It checks:

- each member commit's changes against its stage's [change policy](../runs/changes.md): workflows it changes are staged, and paths the policy drops keep their content;
- a merge's path whose content is its second parent's takes that parent's replayed content; any other path is the merge agent's resolution, which goes through the merge stage's policy, holds no conflict marker, is not under the workflows directory, and is no path a member's policy dropped;
- every message: one to 4,000 characters, without control characters but newlines and tabs, with a first line of at most 72;
- the task branch did not move during the run, or moved by commits that change none of the replay's paths, as a [single commit](../runs/changes.md) is checked.

When a check fails, the run is blocked and nothing is committed.

## Status

The team's status comes from its members':

| Status | When |
| --- | --- |
| `blocked` | A member is `blocked` or `failed`, or the replay failed |
| `decisions` | Otherwise, a member asked for decisions |
| `partial` | Otherwise, a member is `partial`, out of time or budget, waited for a seat or a key, or its commit could not be integrated |
| `done` | Every member that worked is `done` or `skipped` |

- `done` hands the task over to the next node. `partial` keeps the task at the team, and a later run resumes the members that have work left.
- A member that asks for decisions stops; the others go on. Once the decisions are answered, a later run resumes it.
- Members never wait for workflows: their statuses leave out `awaiting-workflow`. A workflow a member changes is staged, and review sees it.
- The record keeps the team's node with each member's status, and each member's outputs under its own stage, so later nodes read them as any node's.
- One run comment per team: a section per member and one for the merge agent ([comments](comments.md)).
