# Profiles

A [profile](../glossary.md#profile) gives some [agent runs](../glossary.md#agent-run) another provider, model or provider settings than the [top level's](../glossary.md#top-level). `profiles` is the list of them:

```yaml
model: deepseek/deepseek-v4.1-flash      # when no profile applies
profiles:
  - name: small-pod
    stages: [code, test]
    max-tasks: 2
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
```

## What a profile sets

| Key | What it is |
| --- | --- |
| `name` | Required. 1 to 64 letters, digits, `.`, `_` or `-`, starting with a letter or a digit, and unique in the list |
| `stages`, `tasks`, `min-tasks`, `max-tasks`, `min-stages`, `max-stages` | Its [conditions](#conditions), all optional |
| `provider`, `model`, and the provider's settings | Where its runs get their model ([providers](providers.md)) |
| `agent-minutes`, `wrap-up-minutes`, `budget-reserve` | Its runs' [agent time](reference.md#agent-time) and budget reserve, as a slower model may need more |
| `concurrency` | How many [instances](../glossary.md#instance) of it run at once ([concurrency](#concurrency)) |
| `group` | The [group](#groups) whose profiles share one instance. 1 to 64 letters, digits, `.`, `_` or `-` |
| `kind` | Its model's kind, `text`, `image`, `video`, `speech`, `music` or `3d`, when Codeman cannot infer it ([groups](#groups)) |

A profile changes nothing else: any other setting in a profile stops the run with an error, and so do `group` and `kind` outside a profile. Budgets and the other limits stay at the top level. The budgets count every agent run in the [ledger](../glossary.md#ledger), whatever profile served it ([budget](../budget/budget.md)).

## Conditions

A profile's [conditions](../glossary.md#profile-condition) sit at its first level, beside its `name`. A profile applies to an agent run when all its conditions hold:

| Condition | Holds when | Without it |
| --- | --- | --- |
| `stages` | The run's [stage](../tasks/stages.md) is one of the list: `plan` (planning), `route` (routing), `web`, `design`, `code`, `test`, `review`, one Codeman publishes besides them, such as `preview`, the [media stages](../tasks/media-stages.md) or [`assets`](../tasks/assets-stage.md), or a [stage of the repository's own](../tasks/stage-instructions.md#new-stages). Each is a [node](../tasks/pipeline.md#nodes) of the pipeline, named by its stage, so a profile serves a node by its stage's name | Every stage |
| `tasks` | The batch's count is exactly this, from 1 to 10 | Any count |
| `min-tasks` | The batch's count is at least this, from 1 to 10 | No lower bound |
| `max-tasks` | The batch's count is at most this, from 1 to 10 | No upper bound |
| `min-stages` | The node runs at least this many stages at once, a whole number from 1 | No lower bound |
| `max-stages` | The node runs at most this many stages at once, a whole number from 1 | No upper bound |

- **The [count](../glossary.md#count)** is the size of the run's [batch](../glossary.md#batch): the tasks that run at once with the same resolved settings.
  - On a pod, a batch may take tasks of the [pool's](../glossary.md#pool-of-organizations) other repositories, which share the pod ([batches across repositories](../runs/batches.md)).
  - On OpenRouter and Serverless, it is the tasks of the [workflow run](../glossary.md#workflow-run) that take the profile.
  - Recording answers and accepting workflows are in no batch.
  - So a planning task on OpenRouter and three code tasks on a pod are two batches, of 1 and of 3.
- **The stages at once** are 1 for a single-stage node. For a [team](../tasks/teams.md), they are the members that work in the round plus the merge agent ([by team size](#by-team-size)).
- **`tasks` goes alone.** `min-tasks` and `max-tasks` go together, as a range, or apart. `tasks` with either, or `min-tasks` above `max-tasks`, stops the run with an error. So does `min-stages` above `max-stages`.
- **Any stage's name.** `stages` takes any name of lowercase letters, digits and hyphens, since an organization's settings serve repositories with different pipelines. `select` warns when a profile names a stage the repository's pipeline does not run, as a node, a team's member or a team's merge agent: it serves nothing there.
- **Only profiles have conditions.** The top level applies when no profile does, so a condition at the top level stops the run with an error that says to write it in a profile.
- **Old conditions.** `when` and `parallel-tasks` stop the run with an error that says what to write ([renamed and removed settings](reference.md#renamed-and-removed-settings)).

## Which applies

The list is an order of preference, from top to bottom. For a ready task, `select` tries:

1. Each profile whose `stages`, `min-stages` and `max-stages` hold for the task's node, in the list's order.
2. For each, its counts from the largest down: the batch forms at the first count that enough ready tasks complete, and that has free seats.
3. Last, the top-level settings, when they have a `model`.

```mermaid
flowchart TD
  R["A ready task: its stage"] --> Q{"The next profile, in list order:<br/>does it serve the stage?"}
  Q -->|yes| C{"At its largest count first:<br/>enough ready tasks, and a free seat?"}
  C -->|yes| P["A batch on this profile"]
  C -->|"no count"| Q
  Q -->|"no profile is left"| T{"Does the top level<br/>have a model?"}
  T -->|"yes, and it has a seat"| Top["A batch on the top-level settings"]
  T -->|"no, or no seat"| W["The task waits"]
```

- The profile that forms the batch gives its values, which replace the top-level ones.
- Runs without an agent, recording answers and accepting workflows, use the top-level settings, and need no model.
- **Put a profile without `stages` last.** It holds for every stage, so the profiles after it serve only as its [fallbacks](#fallback).
- **The order wins over the count.** A profile listed first takes a batch of 1 before a later profile takes a batch of 3. To prefer the larger batch, list its profile first.
- What a profile that names another provider than the top level's keeps of its provider settings is in [provider settings across layers](provider-settings-across-layers.md).
- The run's log names the profile, and the spend table's model and provider columns show what each run used.

## Fallback

A profile that cannot serve a task now leaves it to the next one that holds, in the list's order, and then to the top level: its [fallback](../glossary.md#fallback). A profile cannot serve now when:

| Cause | Seen by | For how long |
| --- | --- | --- |
| Every [instance](../glossary.md#instance) it may run is busy ([concurrency](#concurrency)) | `select`, from the pool's pods and the organization's open runs | Until an instance ends |
| Its provider had no room for a pod: Runpod has no GPU of its type on the allowed clouds, or answers a creation with `400`; no host has vLLM's CUDA with room; a Salad group got no machine within 10 minutes, or none of its 4 nodes downloaded the image fast enough | `open-key`, which refuses the run as `profile-unavailable` at no cost ([pods](../inference/pods.md#no-room)) | 15 minutes: its live pods keep taking tasks, but no new pod is created |

When `open-key` finds no room, the task goes back to its state, and the next run starts at once. That run's `select` sets the profile aside and serves the task with the next one.

A mistake in the settings is not a reason to fall back: a model that does not fit the GPU, an image that cannot serve, or a release the [release policy](../security/release-policy.md) blocks still fails the run, so that it shows.

```yaml
model: deepseek/deepseek-v4.1-flash   # planning, and the last fallback
profiles:
  - name: salad                  # the cheapest, first
    stages: [route, design, code, test, review]
    max-tasks: 1
    provider: salad-pod
    hosts: [community]
    gpu: "RTX 4090 (24 GB)"
    priority: medium
    pod-reuse: run
    model: qwen3-coder:30b
    agent-minutes: 20
    wrap-up-minutes: 5
  - name: runpod                 # when Salad has no seat or no node
    stages: [route, design, code, test, review]
    max-tasks: 1
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
```

| When | A code task runs on |
| --- | --- |
| `salad` has its seat free, and Salad gives the group a node | `salad` |
| `salad`'s one pod is busy | `runpod`, without waiting |
| Salad gives the group no node within 10 minutes | `runpod`, in the next run; `salad` is set aside for 15 minutes |
| `salad` and `runpod` are both busy | OpenRouter, on the top level's model |
| `salad` has its seat free but no live pod, and `runpod`'s live pod has a free seat | `runpod`, unless `warm-pods: in-order` ([warm pods first](#warm-pods-first)) |

`select`'s log says why a task's batch skipped each profile before its own ([forming batches](../runs/batches.md#forming-batches)):

```text
acme/app#4 skipped profile `salad` at 1 task(s): its 1 instance(s) are busy (`concurrency`).
acme/app#4 skipped profile `runpod` at 1 task(s): its provider had no room for a pod, and is set aside until 2026-11-26T19:40:00.000Z.
```

### Warm pods first

A [pod](../glossary.md#pod) that is live, with a free seat, saves the start of a new one: minutes that are paid for, and that delay the task. So, by default, a later profile's live pod comes before a new pod of an earlier profile ([decision 2 of the plan for keeping pods only for runs that will use them](../plans/2026-11-27-keep-pods-only-for-runs-that-will-use-them.md)).

| The first profile that can serve the task | A later profile that holds | The task runs on |
| --- | --- | --- |
| Has a live pod with a free seat | Any | The first profile |
| Would need a new pod | Has a live pod with a free seat | The later profile's pod |
| Would need a new pod | Has none | The first profile, on a new pod |
| Is not a pod provider, such as OpenRouter | Any | The first profile |

- A smaller count of the same profile is not a later profile: a [batch](../glossary.md#batch) does not shrink to fit a live pod.
- A pod whose [leases](../inference/pods.md#leases) all expired has no free seat: it is about to end.
- When the profiles' order means quality rather than price, set `warm-pods: in-order` in the organization's settings, and the order holds.

```yaml
warm-pods: in-order   # the organization's settings (CODEMAN_SETTINGS) only
```

`select`'s log says so:

```text
acme/app#4 skipped profile `salad` at 1 task(s): profile `runpod` has a warm pod with a free seat, which comes before a new pod (`warm-pods`).
acme/app#4 chose the warm pod abc123 of profile `runpod` rather than creating one for profile `salad`.
```

What a `medium` priority means for a run on Salad is in [Salad's priority](../installation/salad.md#pods).

## By team size

`min-stages` and `max-stages` choose a profile by how many stages a node runs at once, so a larger [team](../tasks/teams.md) can take a larger GPU:

```yaml
profiles:
  - name: small-gpu        # single stages, and up to 2 members with the merge agent
    max-stages: 3
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
  - name: big-gpu          # 3 members or more, with the merge agent
    min-stages: 4
    provider: runpod-pod
    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"
    model: qwen3-coder:30b
```

| The node runs | Stages at once | Profile |
| --- | --- | --- |
| One stage, such as code | 1 | `small-gpu` |
| A team whose route chose design and code | 3 | `small-gpu` |
| A team of design, code and test | 4 | `big-gpu` |
| The same team, resumed for its one member left | 2 | `small-gpu` |

- **The members that work in the round** count, not every member the team lists: those the route chose, and not those that ended `done` or `skipped` in the round ([teams](../tasks/teams.md#how-a-team-runs)).
- **The merge agent counts**, and is resolved with the team's count, as each member is. Which profile serves it is still its `stages`: a profile serves it when its `stages` lists `merge`, or when it has none. It counts even when another profile serves it.
- **A team that no settings serve at its count** does not start. The next run's `select` blocks the task, and its panel names the agent and the count. `select` also warns of a team size that no settings serve, from the pipeline: "Team `build`: no settings serve its merge agent when it runs 4 stages at once …".
- **The two do not overlap here**, so their order does not matter. A single stage does not fall back to `big-gpu` when `small-gpu` is busy: add a profile without counts after them for that.
- **The pod's parallel requests** do not follow the count: set them for the team's agents ([calibrating a pod for a team](../tasks/teams.md#calibrating-a-pod-for-a-team)).

## How many tasks a run takes

The profiles' counts also decide how many tasks a workflow run works on at once, each in its own jobs ([runs](../runs/runs-and-jobs.md#runs)). This is the run's **cap**: the largest number the table below gives for any profile, or 1 when no profile has a count. The tasks that other runs of the repository still work on take places of it ([claims](../runs/runs-and-jobs.md#claims)), so a repository runs at most its cap of tasks at once.

| A profile has | It allows |
| --- | --- |
| `tasks: N` | N tasks |
| `max-tasks: M`, with or without `min-tasks` | M tasks |
| `min-tasks` without `max-tasks` | 10 tasks, Codeman's cap |

The run fills its cap in this order:

1. **Tasks without an agent.** Recording answers and accepting workflows come first, and take places of the cap. They are in no batch.
2. **Reserved tasks.** Tasks that another repository's batch reserved for this one, still ready for it ([reservations](../runs/batches.md#reservations)).
3. **Batches.** The other ready tasks, each with the settings it would run with, in the places left ([forming batches](../runs/batches.md#forming-batches)). On a pod, ready tasks of the pool's other repositories complete a batch too.

What happens to a ready task:

| When | The task | What the maintainer sees |
| --- | --- | --- |
| A batch takes it, within the cap | Runs | – |
| A batch would take it now, but the run has no place left | Is left for the next run | No message |
| A batch would take it now, but every instance of each profile that could serve it is busy | Waits for a seat ([concurrency](#concurrency)) | Its panel names the profile it prefers, such as "Waiting for profile `small-pod`: its one instance is busy, as many as its `concurrency` allows. The other settings that could serve it cannot now either." |
| The profile it prefers had no room for a pod, and no other can serve it | Waits for the profile to come back ([fallback](#fallback)) | "Waiting for profile `salad`: its provider had no room for a pod, so Codeman tries it again from 2026-10-29 17:20 UTC." |
| No batch of a count that serves it can be completed | Waits. Every run checks it again. Waiting moves nothing, so it starts no other run | Its labels stay, and its panel says so, such as "Waiting for 4 tasks ready for profile `parallel-tasks`; 3 are, in 2 repositories." |
| Nothing serves its stage at any count: no profile does, and the top level has no `model` | Is blocked: `select` labels it `codeman:blocked` | Its panel names the stage |

To unblock a task, fix the settings, then comment `/codeman continue`. For a task never planned, remove the label instead.

`select`'s log says what it picked, of how many, which tasks wait and which are blocked.

On a pod, these counts also set the engine's [parallel requests](../glossary.md#parallel-requests), unless its settings give them ([Ollama](ollama.md#parallel-requests), [vLLM](vllm.md#parallel-requests)).

## Groups

A profile's role comes from its model's [kind](../glossary.md#kind):

| Kind | The profile serves |
| --- | --- |
| `text`, a language model | The agent of the stages its conditions hold for, as above |
| `image`, `video`, `speech`, `music`, `3d`, a [generator](../glossary.md#generator) | The agent's [tool](../tasks/generator-tools.md) of that kind, in the same stages |

Which generators each provider serves, and their models, are in [providers](providers.md#at-a-glance).

- **A generator never serves the agent.** Its counts do not change how many tasks a run takes.
- **One tool per kind:** the first generator profile of that kind, in the list's order, whose conditions hold for the run.
- **`kind`** is needed only when Codeman cannot infer it from the model, or the model has more than one kind:
  - on `openrouter`, from the model's record: the images, videos and speech APIs it is served by, or chat completions with text output;
  - on a pod, in this order: Ollama's capabilities (`completion`, `image`, `speech`), the Hub's diffusers class, the Hub's task, then `config.json`'s `architectures`;
  - on `runpod-serverless`, always `text`.

  OpenRouter models that make audio only through chat completions are refused: music runs on pods.

- **When kinds are read:** each job that resolves a stage's profiles (`select`, a node's `start`, a team's) reads the kinds of the profiles that may serve that stage, in the list's order, and on a pod the other profiles of their group. Each model is read once per job, from public sources without a key, each request within 10 seconds.
  - **No request** for a profile with `kind`, a profile on `runpod-serverless`, or the top-level settings, which always serve the agent.
  - **A lookup that fails** stops the run with an error that names the profile and asks for its `kind`. Codeman never guesses: a profile whose kind is not known never takes the agent's seat. Set `kind` on a profile whose source is slow or unreachable.

`group: <name>` puts profiles on one [instance](../glossary.md#instance):

| Provider | A group |
| --- | --- |
| `runpod-pod`, `salad-pod` | One pod serves every model of the group. Its first profile, in the list's order, is the pod's primary engine: a language model's, when the group has one |
| `openrouter` | One task key per run pays for the agent and its tools. A generator on OpenRouter must share a group with agent profiles, and serves only their runs. No `music` nor `3d` |
| `runpod-serverless` | One model, and no generator |

- **A group's profiles share its first profile's provider**, and on a pod its `gpu`, `hosts`, `priority`, `pod-reuse` and `fit-margin`: a profile of the group takes them when it does not set them, and another value stops the run with an error.
- **Model, engine and conditions** may differ within a group, but a pod has one language model, its primary engine's: a group's profiles that serve the agent on a pod name the same `model` and `engine`.
- **A generator on a pod outside the agent's group** gets a [tool's pod](../inference/pods.md#a-tools-pod), its group's or its own, which `open-key` opens beside the agent's instance, wherever the agent runs.

```yaml
profiles:
  - name: director          # the agent of two media stages and the preview, on the group's pod
    stages: [image, audio, preview]
    provider: runpod-pod
    gpu: NVIDIA RTX 4090
    model: qwen3-coder:30b
    group: studio
  - name: painter           # their image tool, on the same pod: it takes the group's provider and gpu
    stages: [image, preview]
    model: black-forest-labs/FLUX.2-klein-4B
    group: studio
  - name: narrator          # the audio stage's speech tool, on the same pod
    stages: [audio]
    model: openbmb/VoxCPM2
    group: studio
  - name: writer            # on OpenRouter, the design stage's agent
    stages: [design]
    model: deepseek/deepseek-v4.1-flash
    group: atelier
  - name: illustrator       # its image tool, under the writer's task key
    stages: [design]
    model: bytedance-seed/seedream-4.5
    group: atelier
```

Here one pod serves `qwen3-coder:30b`, FLUX.2 klein and VoxCPM2, and a design run's task key pays for the writer's tokens and the illustrator's images. A media stage that no tool of its kind serves runs without it, with a warning, and makes its files by other means ([media stages](../tasks/media-stages.md#without-its-tools)).

## Concurrency

`concurrency` caps how many [instances](../glossary.md#instance) of a profile, or of the top level, run at once. It brakes how fast spend grows as tasks are created and progress: tasks beyond the cap go to the next profile that serves them ([fallback](#fallback)), or wait for a seat, instead of creating another pod or opening more runs.

```yaml
concurrency: 2           # the top level, and every profile without its own
profiles:
  - name: small-pod
    stages: [code, test]
    max-tasks: 3
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
    concurrency: 1       # one pod at a time, of up to 3 runs
```

| Provider | One instance | `concurrency: 2` with `max-tasks: 3` allows | Counted across |
| --- | --- | --- | --- |
| `runpod-pod`, `salad-pod` | A pod, which serves up to its [capacity](../glossary.md#capacity) | 2 pods, of 3 runs each | The pool's pods |
| `openrouter`, `runpod-serverless` | One batch's runs: the profile's most tasks | 6 tasks with an open run | The organization's tasks with an open run |

- **Default:** 1, a whole number from 1 to 10. A profile without it takes the top level's, and each profile counts its own instances.
- **Where to set it:** the organization's settings and `.codeman/settings.yml`, at the top level or in a profile. Not a manual run's input nor a task's command: a task cannot raise a shared brake.
- **What counts together:** the instances of the same profile with the same resolved settings, its batch key ([batches](../runs/batches.md#terms)). A task's `/codeman set model` or `gpu` makes other settings, with their own count.
- **What counts as busy:** a pod being created, serving, or abandoned, which still bills; a task with a run whose [budget reservation](../budget/budget.md#reservations) is open and not expired. A task counts once: a [team's](../tasks/teams.md#seats-keys-and-time) agents share its seat.
- **A kept pod** has all its seats free, so the next batch takes it ([keeping](../inference/pods.md#keeping)).
- **A [tool's pod](../inference/pods.md#a-tools-pod)** counts against its generator profile's `concurrency`. But `select` admits a task by its agent's seats only, so a tool's pod at its cap is a known limitation: `open-key` refuses that pod's run, and the agent goes without the tool, with a warning, a [media stage's](../tasks/media-stages.md#without-its-tools) too.
- **Lowering it** terminates nothing: it takes effect as pods end and runs close.

> [!NOTE]
> Pods are shared across a [pool](../glossary.md#pool-of-organizations), so its organizations share a pod profile's instances. OpenRouter and Serverless runs count per organization.

A task beyond the cap:

| When | The task | What the maintainer sees |
| --- | --- | --- |
| `select` sees every instance busy | Goes to the next profile that holds ([fallback](#fallback)). Without one, waits, with its labels. Every run checks it again | "Waiting for profile `small-pod`: its one instance is busy, as many as its `concurrency` allows. Codeman checks again at every run." |
| Another run took the last seat between `select` and `open-key` | `open-key` refuses its run as `concurrency-reached`, at no cost. The task goes back to its previous state, not blocked, and the next run starts at once to make it wait | "Profile `small-pod` already runs its one instance, as many as its `concurrency` allows. Codeman will try again in a later run." |

A waiting task moves at its repository's next run. On a pod, any run of the pool that sees a seat free can also complete a batch with it from the [board](../runs/batches.md#the-board).

The choices are in the [plan for limiting concurrent instances of a profile](../plans/2026-10-29-limit-concurrent-instances-of-a-profile.md).

## Layers

Profiles follow the [layers](reference.md#layers):

- **The list is one value.** A layer that sets `profiles` overrides its base's list whole. So a repository's file with `profiles` replaces the organization's list, its counts too, and `profiles: []` removes it.
- **A profile's base is the top level**, a manual run's inputs included, and its values override it. So a manual run's `model` applies only to the runs whose profile sets none.
- **A task's `/codeman set model`** is for the top level's provider: it overrides the profiles on that provider, and a profile on another provider keeps its own model.
- **With no top-level model**, a task's `/codeman set model` gives the top level one for that task. It then serves the task's runs that no profile serves.
- **A task's `/codeman set gpu`** applies to the runs whose provider accepts it. When the task's `model` or `gpu` does not fit, see [the model](provider-settings-across-layers.md#the-model).

## Checks

No setting is required, at the top level or in a profile. The settings are checked as a whole, whichever stage runs, so a mistake stops the first run:

| Mistake | Error |
| --- | --- |
| A profile has no `model` and inherits none | "Profile `<name>` has no `model`, and the top-level settings have none to inherit: set one in the profile." |
| A profile names another provider than the top level's and sets no `model` | The error under [the model](provider-settings-across-layers.md#the-model). Neither a manual run's input nor a task's command makes up for it |
| The top level, or a profile with what it inherits, does not fit its provider on its own, without the task's commands | The provider's error, naming the profile when it is one |

A top level without a model serves no run, so only what its provider accepts is checked, not what it requires.

## Example

Planning on OpenRouter, and the other stages on Runpod pods: exactly 4 tasks on a full GPU, or up to 3 on a MIG partition of one. The top level sets no model: every stage has a profile. `src/settings.test.ts`, `src/tasks.test.ts` and `src/steps/flow.test.ts` read this example and assert what follows.

```yaml
task-budget: 2
monthly-budget: 20
profiles:
  - name: planner
    stages: [plan]
    model: deepseek/deepseek-v4.1-flash
  - name: parallel-tasks
    stages: [route, web, design, code, test, review]
    tasks: 4
    provider: runpod-pod
    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"
    model: qwen3-coder:30b
  - name: mig
    stages: [route, web, design, code, test, review]
    max-tasks: 3
    provider: runpod-pod
    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb"
    model: qwen3-coder:30b
```

A run takes up to 4 tasks. Planning runs on OpenRouter whatever the count.

| Ready tasks | The run takes | Profile |
| --- | --- | --- |
| A planning task | It, in a batch of its own | `planner`, on OpenRouter |
| 4 or more past planning | 4, on one full-GPU pod | `parallel-tasks` |
| 1 to 3 past planning | All of them, on one MIG pod | `mig` |
| 1 planning task and 3 code tasks | All 4, in batches of 1 and 3 | `planner`, and `mig` for the code tasks |
| 2 past planning here, and 2 in another repository of the pool with the same profiles | Its 2, in a batch of 4 on one full-GPU pod, 2 in each repository's run | `parallel-tasks` |

With other settings:

| Settings | Ready tasks | Result |
| --- | --- | --- |
| Without `mig` | 3 past planning | They wait, each panel saying "Waiting for 4 tasks ready for profile `parallel-tasks`; 3 are, in 1 repository." |
| Without `review` in the pod profiles' stages | A task reaching review | It is blocked: no settings apply to the review stage |

## Where the choices were made

- The profiles: the [inference profiles plan](../plans/2026-10-06-parallel-tasks-and-inference-profiles.md), decisions 4 to 6.
- Their names: the [provider settings plan](../plans/2026-10-08-provider-settings.md).
- The conditions and counts: the [plan for profiles that pick the tasks](../plans/2026-10-08-profiles-pick-the-tasks.md).
- Counts as batches: the [plan for GPU batches across repositories](../plans/2026-10-13-gpu-batches-across-repositories.md).
- Concurrency: the [plan for limiting concurrent instances of a profile](../plans/2026-10-29-limit-concurrent-instances-of-a-profile.md).
- The stages at once: the [plan for profiles by team size](../plans/2026-12-07-profiles-by-team-size.md).
- Groups, kinds and generators: the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decisions 3, 4, 12 and step 10b.
- The list's order and the fallback: the [plan for falling back to the next profile](../plans/2026-10-29-fall-back-to-the-next-profile.md).
