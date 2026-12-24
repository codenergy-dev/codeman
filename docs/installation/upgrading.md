# Upgrading

This page lists the changes of Codeman that ask something of an installation, and what Codeman does with what older versions left behind. Read the entries after the version you run, oldest first.

## Find your version

The version of Codeman a repository runs is [Codeman's commit](../glossary.md#codemans-commit).

- **Since `4bfb317`** (2026-11-30), it is the SHA after the `@` of each `uses: codenergy-dev/codeman/.github/workflows/…` in your `codeman.yml` and `codeman-task.yml`:

  ```sh
  grep -n "uses: codenergy-dev/codeman/" .github/workflows/codeman.yml .github/workflows/codeman-task.yml
  ```

- **From `7e2a137`** (2026-10-14) **to then**, it is the `CODEMAN_COMMIT_SHA` variable. A repository's variable overrides the organization's ([gh variable list](../web/github-cli/gh-variable-list.md)):

  ```sh
  gh variable list --repo <owner>/<repository> --json name,value
  gh variable list --org <organization> --json name,value
  ```

- **Before**, it is the SHA in the workflow files' `uses: codenergy-dev/codeman@<sha>` lines.

A commit's date, and whether your commit includes a change ([compare two commits](../web/github/rest-api-endpoints-for-commits.md#compare-two-commits)):

```sh
gh api repos/codenergy-dev/codeman/commits/<your commit> --jq .commit.committer.date
gh api repos/codenergy-dev/codeman/compare/<change commit>...<your commit> --jq .status
```

The second prints `ahead` or `identical` when your commit includes the change, and `behind` when it does not.

```mermaid
flowchart TD
  S["Your .github/workflows/codeman.yml"] --> W1{"Has uses: codenergy-dev/codeman/<br/>.github/workflows/select.yml@SHA?"}
  W1 -- yes --> N["Your version is that SHA"]
  W1 -- no --> Q{"Has uses: codenergy-dev/codeman@SHA?"}
  Q -- yes --> O["Your version is that SHA, before 2026-10-14.<br/>You will copy the templates again:<br/>add CODEMAN_KEY_ENCRYPTION_SECRET first"]
  Q -- no --> V["Your version is CODEMAN_COMMIT_SHA"]
  N --> T["Apply every change after it, oldest first"]
  O --> T
  V --> T
  T --> P{"Is the organization in a pool?"}
  P -- yes --> PA["Pin the new commit<br/>in every member together"]
  P -- no --> R["Pin it in the repository's files"]
  PA --> W["Run Codeman by hand: select passes"]
  R --> W
```

## How to upgrade

1. **List the changes** after your commit in the [changes table](#changes), and read their entries, oldest first.
2. **Fix the settings** that an entry names. Old settings stop the [workflow run](../glossary.md#workflow-run) with an error that says what to write.
3. **Add the secrets and variables** that an entry names, before copying any template that needs them.
4. **Wait for the [pods](../glossary.md#pod) to end**, when an entry says so. Runpod's console shows none.
5. **Pin the new commit** in both workflow files, in place of the old SHA after each `@` of Codeman's workflows, between runs ([check that no run is in progress](backend-maintenance.md#check-that-no-run-is-in-progress)). Check it first, as in [choose Codeman's commit](setup.md#choose-codemans-commit). In a [pool of organizations](../glossary.md#pool-of-organizations), pin the same commit in every member together ([pool](pool.md#add-an-organization)). Before [Codeman's workflows pinned by SHA](#codemans-workflows-pinned-by-sha), set `CODEMAN_COMMIT_SHA` instead.
6. **Copy both templates again** from the new commit, and pin it in them, when an entry says so, or when a job fails with `This workflow's files are template version …, but Codeman at commit … expects version …` ([template version](../glossary.md#template-version)).
7. **Check it.** Run Codeman by hand, as in [check the setup](setup.md#6-check-the-setup): `select` passes.

> [!IMPORTANT]
> Copying the templates again replaces the jobs you added to the pipeline, `codeman-task.yml`. Keep them: copy them into the new one.

> [!IMPORTANT]
> Templates copied from `362a8da` on pass only `CODEMAN_KEY_ENCRYPTION_SECRET`. Add it before copying them, or every `open-key` fails ([secret renamed](#secret-renamed)).

### Roll back

1. Pin back the commit you ran, between runs, in every member of the pool together.
2. If you copied the templates again and their template version differs from the older commit's, copy the older commit's templates too. The failing job says so. Rolling back across [Codeman's workflows pinned by SHA](#codemans-workflows-pinned-by-sha) has steps of its own.
3. Do not roll back across an entry whose [backend](../glossary.md#backend) data moved: [GPU batches across repositories](#gpu-batches-across-repositories). Older versions do not read `pools/`, and older and newer versions do not share pods.

## Changes

| Since | Change | Commit | Who is affected | Action | Breaking |
| --- | --- | --- | --- | --- | --- |
| 2026-10-07 | [Workflow files copied before the backend](#workflow-files-copied-before-the-backend) | `e694970`, `0bf6daa`, `42e6b83` | Workflow files copied before the ledger | Copy both templates, set up the backend | Yes: `select` fails |
| 2026-10-08 | [Old setting names](#old-setting-names) | `27f0ece` | Settings with `inference`, `gpu-*`, `serverless-endpoint` or `inference-profiles` | Rename | Yes: the run stops |
| 2026-10-08 | [A model per provider](#a-model-per-provider) | `ac75773` | A layer or profile that changes provider without a `model` | Add `model` | Yes: the run stops |
| 2026-10-08 | [Profiles pick the tasks](#profiles-pick-the-tasks) | `ab6a93f` | Settings with `when` or `parallel-tasks` | Rewrite the counts | Yes: the run stops |
| 2026-10-08 | [Ollama settings on pods](#ollama-settings-on-pods) | `91600ce` to `c983069`; on pods from `df7b528` | Pod profiles with an `ollama:` block | None | No |
| 2026-10-13 | [Pods fit the GPU](#pods-fit-the-gpu) | `2429c0d` to `95962c0`; on pods from `df7b528` | Pod profiles | Check two things | No |
| 2026-10-13 | [vLLM on pods](#vllm-on-pods) | `513f4d9`; vLLM image from `df7b528` | Pod profiles that change engine | Check three things | No |
| 2026-10-13 | [GPU batches across repositories](#gpu-batches-across-repositories) | `3ea1e27` to `f2c2a74` | Every repository; pods most | Ordered steps | Yes |
| 2026-10-14 | [Secret renamed](#secret-renamed) | `362a8da` | Every installation | Add the new secret before copying the templates | Once the templates are copied |
| 2026-10-14 | [Codeman's commit from a variable](#codemans-commit-from-a-variable) | `7e2a137`, `840e90b` | Workflow files with `uses: codenergy-dev/codeman@` | Add the variable, copy both templates | Yes |
| 2026-10-14 | [Backend mapping gains repository_id](#backend-mapping-gains-repository_id) | `c4da7e2` | Backends set up before, moving to the listed-repositories condition | Update the mapping | No |
| 2026-10-15 | [The dispatch reads the default branch](#the-dispatch-reads-the-default-branch) | `e26a8c9`, fixed by `e0370fd` | Repositories whose batches take another repository's tasks | Copy `codeman.yml` | Dispatches fail |
| 2026-10-15 | [A spent pod waits for its close](#a-spent-pod-waits-for-its-close) | `ca7f3e8`; on pods from `c69ea45` | Pod runs | None | No |
| 2026-10-19 | [Review rounds block at max-runs](#review-rounds-block-at-max-runs) | `503e9fc` | Tasks that reach review | None, or raise `max-runs` | No |
| 2026-10-28 | [Agent time in the settings](#agent-time-in-the-settings) | `50c9a5a` | Every installation, and copies of `codeman-task.yml` that changed `agent-minutes` | Copy both templates; move a changed `agent-minutes` to the settings | Yes: template version 2 |
| 2026-10-29 | [One instance of a profile at a time](#one-instance-of-a-profile-at-a-time) | `447fd2d` | Profiles that ran several pods, or several batches, at once | Set `concurrency` to keep them | No: tasks wait instead |
| 2026-10-29 | [Salad pods, and the hosts of a pod](#salad-pods-and-the-hosts-of-a-pod) | `190f93f`, `cff2d2a` | Every installation | Copy both templates; for Salad, add its secret and variables | Yes: template version 3 |
| 2026-10-29 | [Profiles fall back in the list's order](#profiles-fall-back-in-the-lists-order) | `3a0ac54` to `79859a4` | Settings where several profiles, or a profile and a top-level `model`, serve one stage | Reorder the profiles if needed | No: tasks may run on a later profile instead of waiting |
| 2026-10-30 | [Pods start from official images](#pods-start-from-official-images) | `07994f0` to `9e1182e` | Pod profiles, and a `pod-image` input | Check three things | No |
| 2026-11-05 | [Runner label pinned](#runner-label-pinned) | `f54a771` | Every installation | Change `runs-on` to `ubuntu-24.04`, or copy both templates | No |
| 2026-11-25 | [Runner label moved to Ubuntu 26.04](#runner-label-moved-to-ubuntu-2604) | `2a7af34` | Every installation | Change `runs-on` to `ubuntu-26.04`, or copy both templates | No |
| 2026-11-26 | [Attachments reach the agent](#attachments-reach-the-agent) | `6b20bf5` | Every installation | Copy both templates | Yes: template version 4 |
| 2026-11-26 | [Release assets reach the agent](#release-assets-reach-the-agent) | `50c20d2` | Private repositories whose issues attach files | Give such files through a release | No |
| 2026-11-27 | [Runs wrap up before their budget runs out](#runs-wrap-up-before-their-budget-runs-out) | `6f8e966` to `2022adc` | Every installation | None, or set `budget-reserve` | No |
| 2026-11-27 | [A margin on cached fits](#a-margin-on-cached-fits) | `a23660c` to `2f0a695` | Pod profiles whose model the GPU's memory bounds | None, or set `fit-margin` | No: pods start from the cache with a smaller context |
| 2026-11-27 | [Salad pods count as Salad bills them](#salad-pods-count-as-salad-bills-them) | `7a4a18b` | Salad pod profiles | None | No: Salad runs and pods count less |
| 2026-11-27 | [Each task starts its next run](#each-task-starts-its-next-run) | `02960fb` | Every installation; a pool together | Ordered steps: copy both templates | Yes: template version 5 |
| 2026-11-28 | [Pods go to the runs that will use them](#pods-go-to-the-runs-that-will-use-them) | `6e5a22c` | Pod profiles | None beyond version 5's templates; set `warm-pods: in-order` to keep the profiles' strict order | No: tasks may run on a later profile's warm pod |
| 2026-11-30 | [Codeman's workflows pinned by SHA](#codemans-workflows-pinned-by-sha) | `4bfb317` | Every installation; a pool together; every backend | Ordered steps: copy both templates, pin the commit, delete `CODEMAN_COMMIT_SHA`, then tighten the backend's condition | Yes: template version 6 |
| 2026-11-30 | [The task pipeline](#the-task-pipeline) | `8de1f7c` | Every installation; a pool together; tasks in flight | Copy both templates, pin the commit; replan or relabel tasks in flight | Yes: template version 7, record version 3 |
| 2026-12-01 | [Several stages per run](#several-stages-per-run) | `4a24cc9` to `c60af04` | Every installation; a pool together | Pin the new commit in both files | No: template version 7 stays |
| 2026-12-01 | [Stage instructions as Markdown](#stage-instructions-as-markdown) | `94669e3` and after | Every installation; repositories with `.codeman/stages/` | Pin the new commit in both files | No: template version 7 stays |
| 2026-12-02 | [Checks and hooks](#checks-and-hooks) | `eb60a5c` and after | Every installation | Pin the new commit in both files; add two permissions to `codeman.yml` before a `ci` check | No: template version 7 stays |
| 2026-12-04 | [Team mode](#team-mode) | `963f66b` and after | Every installation; pipelines with a stage of their own called `merge` | Pin the new commit in both files; rename such a stage | No: template version 7 stays |
| 2026-12-05 | [A pod's cost by its requests](#a-pods-cost-by-its-requests) | `fe146ac` and after | Pod profiles; a pool together | Pin the new commit in both files | No: template version 7 stays; tasks may pay less or more of a shared pod |
| 2026-12-06 | [The preview stage](#the-preview-stage) | `2dfc5af` | Every installation, which may now use it; pipelines with a stage of their own called `preview` | Pin the new commit in both files; rename such a stage | No: template version 7 stays |
| 2026-12-07 | [The docs stage](#the-docs-stage) | `80e0972` | Every installation, which may now use it; pipelines with a stage of their own called `docs` | Pin the new commit in both files; rename such a stage | No: template version 7 stays |
| 2026-12-07 | [Profiles by team size](#profiles-by-team-size) | `97c3207` | Every installation, which may now use it; organizations whose shared settings would use it | Pin the new commit in every repository before shared settings use `min-stages` or `max-stages` | No: template version 7 stays |
| 2026-12-08 | [Generators and media stages](#generators-and-media-stages) | `58dff0c` and after | Every installation, which may now use them; pipelines with a stage of their own called `image`, `video`, `audio` or `model-3d` | Pin the new commit in every repository before shared settings use `group` or `kind`; rename such a stage | No: template version 7 stays |
| 2026-12-21 | [Pods stop sooner once nobody uses them](#pods-stop-sooner-once-nobody-uses-them) | `5e3f280` | Pod profiles and tools' pods | Pin the new commit in both files | No: template version 7 stays |
| 2026-12-23 | [Media stages in teams, and the assets stage](#media-stages-in-teams-and-the-assets-stage) | `9d588ba` and after | Every installation; pipelines with a media node, or a stage of their own called `assets`; shared settings with `min-stages` or `max-stages` | Pin the new commit in both files; move a media node after review; remove `routed: false` from a media stage's file; rename such a stage | Yes for those pipelines: `select` refuses them. Template version 7 stays |
| 2026-12-23 | [A failed route blocks the task](#a-failed-route-blocks-the-task) | `be0c514` | Every installation; tasks whose routing agent fails or writes an output Codeman cannot use | None | No: template version 7 stays |

The [older versions](#older-versions) entries say what Codeman does with tasks, pod images and records from before some of these changes.

## Settings

### Old setting names

- **Since:** 2026-10-08, `27f0ece` ([provider settings plan](../plans/2026-10-08-provider-settings.md)).
- **Who is affected:** settings that use an old name, in `.codeman/settings.yml`, the organization's `CODEMAN_SETTINGS` or a profile; and tasks that changed their GPU with `/codeman set gpu-type`.
- **Breaking:** yes. The run stops with an error that gives the new name.

#### What to do

Rename, in each of those places:

| Before | Now |
| --- | --- |
| `inference: openrouter` | `provider: openrouter`, or nothing, since it is the default |
| `inference: self-hosted` with `gpu-mode: pod`, or no `gpu-mode` | `provider: runpod-pod` |
| `inference: self-hosted` with `gpu-mode: serverless` | `provider: runpod-serverless` |
| `gpu-type` | `gpu` |
| `serverless-endpoint` | `endpoint` |
| `gpu-provider`, `gpu-mode` | Nothing: they go |
| `inference-profiles` | `profiles` |

A task that changed its GPU with `/codeman set gpu-type` needs `/codeman set gpu` instead. The old command is reported as a problem that gives the new name.

#### How to verify

Run Codeman by hand: `select` passes, with no error naming an old setting.

### A model per provider

- **Since:** 2026-10-08, `ac75773` ([model per provider plan](../plans/2026-10-08-model-per-provider.md)).
- **Who is affected:** a repository's file or a profile that names another [inference provider](../glossary.md#inference-provider) than the one it inherits, without a `model` of its own.
- **Breaking:** yes. The first run stops with an error that names it.

#### What to do

1. Add the model the new provider serves, such as `model: qwen3-coder:30b` to a profile with `provider: runpod-pod` that inherits OpenRouter from the [top level](../glossary.md#top-level).
2. Note that a task's `/codeman set model` now applies only to the runs on the top level's provider ([the model](../settings/provider-settings-across-layers.md#the-model)).

#### How to verify

Run Codeman by hand: `select` passes.

### Profiles pick the tasks

- **Since:** 2026-10-08, `ab6a93f` ([plan for profiles that pick the tasks](../plans/2026-10-08-profiles-pick-the-tasks.md)).
- **Who is affected:** settings with a profile's `when`, or with `parallel-tasks`, in `.codeman/settings.yml`, the organization's `CODEMAN_SETTINGS` or a profile.
- **Breaking:** yes. Settings written before stop the run with an error that says what to write instead.

A [profile](../glossary.md#profile)'s [conditions](../glossary.md#profile-condition) now sit at its first level, the profiles' [counts](../glossary.md#count) decide how many tasks a run takes, and no setting is required.

#### What to do

| Before | Now |
| --- | --- |
| `when:` with `stages: [code]` under it | `stages: [code]` in the profile, beside its `name` |
| `parallel-tasks: N` under a profile's `when` (at least N tasks) | `min-tasks: N` in the profile; or `tasks: N` for exactly N, `max-tasks` for at most |
| `parallel-tasks: N` at the top level | `max-tasks: N` (or `tasks: N`) in a profile: the largest count a profile names is how many tasks a run takes. A profile with only a `name` and `max-tasks: N` is enough: it changes nothing else |
| `parallel-tasks: 1`, or none | Nothing: one task at a time when no profile has a count |
| `model` required at the top level | Optional: without it, only profiles serve agent runs, and each sets its own `model` |

For example:

```yaml
# Before
model: deepseek/deepseek-v4.1-flash
parallel-tasks: 3
profiles:
  - name: small-pod
    when:
      stages: [code, test]
      parallel-tasks: 2
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b

# Now
model: deepseek/deepseek-v4.1-flash
profiles:
  - name: small-pod
    stages: [code, test]
    min-tasks: 2
    max-tasks: 3
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
```

`small-pod`'s `max-tasks: 3` makes runs of up to 3 tasks, as `parallel-tasks: 3` did. The top level serves the other runs, at any count. Without a profile that names a count, add one with only a `name` and `max-tasks: 3`.

The workflow files need no change: the run's matrix already follows what `select` picks.

Behind the change ([profiles](../settings/profiles.md#how-many-tasks-a-run-takes)):

- a task that its profiles serve only with more tasks than are ready now waits, and its panel says so;
- a task whose stage nothing serves at any count is blocked.

#### How to verify

Run Codeman by hand: `select` passes. A run with ready tasks starts a `task` job per task it took, up to the largest count.

### Review rounds block at max-runs

- **Since:** 2026-10-19, `503e9fc` ([plan for the max-runs counters](../plans/2026-10-19-align-the-max-runs-counters.md)).
- **Who is affected:** every repository whose tasks reach review; most, those with `max-runs: 1`.
- **Breaking:** no. Nothing changes in settings or workflow files.

[Review rounds](../glossary.md#review-round) now block a task at the `max-runs`th `changes` in a row, as a stage's [runs in a row](../glossary.md#runs-in-a-row) do at the `max-runs`th unfinished run ([runs in a row and review rounds](../tasks/stages.md#runs-in-a-row-and-review-rounds)):

- review blocks one round sooner: with `max-runs: 3`, at the 3rd `changes` in a row instead of the 4th;
- with `max-runs: 1`, every `changes` blocks the task: review no longer sends the work back on its own;
- tasks in progress follow the new rule from their next `changes`. Their record needs no change.

#### What to do

Nothing. To keep review's old limit, set `max-runs` one higher, which also gives each stage one more run.

Copying `codeman.yml` again is optional: it updates the description of the manual run's `max-runs` input.

#### How to verify

A task blocked by review's rounds says "Review asked for changes 3 times in a row (`max-runs` is 3)".

### One instance of a profile at a time

- **Since:** 2026-10-29, `447fd2d` ([plan for limiting concurrent instances of a profile](../plans/2026-10-29-limit-concurrent-instances-of-a-profile.md)).
- **Who is affected:** settings whose profile, or top level, ran several [instances](../glossary.md#instance) at once: several pods of the same settings, or several batches of OpenRouter or Serverless runs, in the pool or the organization.
- **Breaking:** no. No setting stops the run, but tasks that ran at once now wait for each other.

The new `concurrency` setting caps a profile's instances, 1 by default ([concurrency](../settings/profiles.md#concurrency)). Before, a task that found every pod of its settings full created another, and OpenRouter and Serverless runs had no cap but each run's.

#### What to do

To keep running several at once, set `concurrency` at the top level, for every profile, or in the profiles that need it:

```yaml
concurrency: 2
profiles:
  - name: solo
    stages: [plan]
    tasks: 1
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
    concurrency: 3
```

The workflow files need no change. Pods and runs from before the change carry no batch key and count for none, so the cap holds fully once they end.

#### How to verify

A task beyond the cap keeps its labels, and its panel says "Waiting for profile `<name>`: its one instance is busy, as many as its `concurrency` allows."

### Profiles fall back in the list's order

- **Since:** 2026-10-29, `3a0ac54` to `79859a4` ([plan for falling back to the next profile](../plans/2026-10-29-fall-back-to-the-next-profile.md)).
- **Who is affected:** settings where more than one profile serves a stage, or a profile and a top-level `model` do.
- **Breaking:** no. No setting stops the run, but a task may run on other settings than before.

Two things changed in which settings serve a task ([which applies](../settings/profiles.md#which-applies)):

| | Before | Now |
| --- | --- | --- |
| Order | The largest count that ready tasks complete first, then the first profile that holds at it | The first profile in the list that can form a batch, then its largest count |
| A profile with every instance busy | The task waits for a seat | The next profile that holds serves it, then the top level ([fallback](../settings/profiles.md#fallback)) |
| A pod provider without room | `open-key` fails, and the task is blocked | The run is refused as `profile-unavailable`, at no cost, and the next run serves the task with the next profile |

#### What to do

1. Read the profiles of each stage from top to bottom: that is now the order of preference. To prefer a larger batch, list its profile first.
2. A task that should wait for its profile rather than run on another: narrow the other profiles' `stages` or counts so they do not hold for it, or remove the top-level `model` when every stage has a profile.

The workflow files need no change. A pool's members on an older version keep forming their batches by count; their offers on the board carry no place.

#### How to verify

When the first profile is busy, the next ready task's run log says "Profile `<next>` applies to this run." A task that no profile can serve says why the one it prefers cannot, and "The other settings that could serve it cannot now either."

### Runs wrap up before their budget runs out

- **Since:** 2026-11-27, `6f8e966` to `2022adc` ([plan to wrap up before the budget runs out](../plans/2026-11-27-wrap-up-before-the-budget-runs-out.md)).
- **Who is affected:** every installation.
- **Breaking:** no. Settings and workflow files need no change, and the template version stays.

| | Before | Now |
| --- | --- | --- |
| A run at the end of its budget | Its provider refused it, and its work was lost when the agent had not written its output | At `100 - budget-reserve` percent of its limit, 90% by default, a routed stage's agent is stopped and [wraps up](../runs/agent.md#wrap-up) |
| A run at 80% of its time or budget | Nothing | The agent gets a [notice](../runs/agent.md#the-notice), and saves its work |
| The wrap-up after a timeout | A new session | The agent's own session |
| Review cut short | Nothing kept | A wrap-up, and the new review status `partial`, whose summary the next review run gets as notes |
| A run its provider refused for budget | "The agent did not write output.json." | Out of budget: "The run's budget ran out. Its work so far is committed." |

A run now ends sooner than its budget allows: the reserve pays for the wrap-up. A pod's gateway gains `GET /run`, which the agent job reads; pods download their gateway from the commit that creates them, so they have it, and one without it leaves the watch to the time alone.

#### What to do

Nothing. To keep a run going to its limit, set `budget-reserve: 0`, or `wrap-up-minutes: 0` to turn off the wrap-up too ([agent time](../settings/reference.md#agent-time)).

#### How to verify

The log of an `agent` job that reached 80% of its time or budget shows "Notice to the agent".

### A margin on cached fits

- **Since:** 2026-11-27, `a23660c` to `2f0a695` ([plan to leave a margin on cached fits](../plans/2026-11-27-leave-a-margin-on-cached-fits.md)).
- **Who is affected:** pod profiles that start from the [cache of fits](../settings/pod-engines.md#the-cache-of-fits) with a context the GPU's memory bounded: below the model's own, as with most vLLM pods. A context at the model's own is unchanged.
- **Breaking:** no. Settings and workflow files need no change, and the template version stays.

| | Before | Now |
| --- | --- | --- |
| A pod that starts from the cache | With the cached context | 10% below it, in multiples of 1024 tokens, at least 64000 ([the margin](../settings/pod-engines.md#the-margin)) |
| A host with a little less free memory | A restart, 2 to 3 minutes on vLLM | Serves at once |
| A vLLM search that started from the cache | Its record lost the model's own context | Its record keeps it |

Records written before it without the model's own context, such as a vLLM search that started from the cache, count as bounded and get the margin. The pod settings, and so the pods that tasks share, stay the same with the default margin.

#### What to do

Nothing. To start with the cached context as before, set `fit-margin: 0` at the top level or in the profile ([providers](../settings/providers.md)). A pod with a margin other than 10 does not share a pod with one at the default.

#### How to verify

The `open-key` log of a task that creates a pod from the cache shows "The cache of fits gives these settings a context of 131200 tokens; with the margin of 10% (`fit-margin`), the pod starts with 117760."

### Salad pods count as Salad bills them

- **Since:** 2026-11-27, `7a4a18b` ([plan to count Salad pods as Salad bills them](../plans/2026-11-27-count-salad-pods-as-salad-bills-them.md)).
- **Who is affected:** Salad pod profiles (`provider: salad-pod`). Runpod is unchanged.
- **Breaking:** no. Settings and workflow files need no change, and the template version stays.

| | Before | Now |
| --- | --- | --- |
| An open run's limit, and the spend the agent job [watches](../runs/agent.md#the-watch) | From the group's creation, the allocation and the image's download included | From when Salad began billing the pod, once it serves ([the months](../budget/spend.md#the-months)) |
| A run that waited for the pod's start | From the group's creation | The same as the run that created the pod |
| A task's pod, on a run that did not create it | From the group's creation | From when Salad began billing the pod |
| A pod that ended itself, deleted later | Its life ran to the deletion, often a sweep many minutes later | Its life ends at its instance's stop, when Salad still tells it |

So a Salad run whose pod was slow to start has more of its budget for the agent, and the organization's month counts less untracked time. A run still counts from the group's creation when Salad no longer tells the same start at its close. Pods already running take the new start too: it reaches their gateway as the run's start, which any gateway takes.

#### What to do

Nothing.

#### How to verify

The `open-key` log of a task on a new Salad pod shows "The provider began billing pod … minutes after its creation: the run counts from then." A swept pod that had ended itself logs "It had stopped at" with its instance's stop.

## Workflow files and secrets

### Workflow files copied before the backend

- **Since:** 2026-10-07: the [ledger](../glossary.md#ledger), `e694970`; the budgets from the ledger, `0bf6daa`; the pod registry, `42e6b83` ([backend plan](../plans/2026-10-07-firestore-backend.md)).
- **Who is affected:** workflow files copied before the backend; with pods, every repository of the organization.
- **Breaking:** yes. Older workflow files fail in `select`, before they mark any task, since they pass none of the backend's variables.

#### What to do

1. **Set up the backend**, as in [installation](setup.md#4-set-up-the-backend).
2. **Copy both templates again.** The jobs that record runs need their new permissions, variables and the run's ID in the ledger.
3. **Move any steps you added** to the `agent` job into `codeman-task.yml`. It holds each task's jobs since `b8c1ddc` (2026-10-06).
4. **Copy them even after the backend**, if they were copied before the budgets came from the ledger. Those files pass neither the organization's monthly budget nor the task's spend from `close-key` to `apply`.
5. **With pods, update every repository of the organization at once** to a version with the pod registry. Its `open-key` terminates the organization's pods created by older versions, which the registry does not hold. Older versions cannot share the newer pods.

Files copied before `31ced3a` (2026-10-06) also ignore the organization's `CODEMAN_SETTINGS`: they do not pass it to `select` ([layers](../settings/reference.md#layers)). Copying the templates again fixes that too.

#### How to verify

The first run that finds a task writes the first documents: **Databases & Storage → Firestore → Data** shows `organizations/<owner>/runs` and `events`.

### Secret renamed

- **Since:** 2026-10-14, `362a8da`.
- **Who is affected:** every installation that has `CODEMAN_OPENROUTER_KEY_ENCRYPTION_SECRET`.
- **Breaking:** once the templates are copied again. Templates copied from this change on pass only the new name. Without the new secret, every `open-key` fails with `Input required and not supplied: encryption-secret`, so no agent runs.

`CODEMAN_OPENROUTER_KEY_ENCRYPTION_SECRET` is now `CODEMAN_KEY_ENCRYPTION_SECRET`, since it also protects the [gateway](../glossary.md#gateway) tokens of self-hosted runs. Workflow files copied before keep passing the old name, and work until they are replaced.

#### What to do

1. Add the secret under the new name where the old one is. The same value will do.
2. Then copy the templates again.
3. Then remove the old one.

#### How to verify

- `gh secret list --repo <owner>/<repository>`, or `--org <organization>`, lists `CODEMAN_KEY_ENCRYPTION_SECRET` ([gh secret list](../web/github-cli/gh-secret-list.md)).
- The next `open-key` passes.

### Codeman's commit from a variable

- **Since:** 2026-10-14, `7e2a137`; and `840e90b`, which runs only commits of Codeman's `main` ([plan for Codeman's commit from a variable](../plans/2026-10-14-commit-from-a-variable.md)).
- **Who is affected:** workflow files with `uses: codenergy-dev/codeman@<sha>`.
- **Breaking:** yes. Until the templates are copied again, the files keep running the commit written in them. Pointed by hand at a commit since the plan, they fail at once, saying they pass no template version.

The workflow files name no commit of Codeman: each job that runs it checks it out at the commit in the `CODEMAN_COMMIT_SHA` variable.

#### What to do

Once, in each repository:

1. **Add `CODEMAN_COMMIT_SHA`**, in the organization or the repository: a full commit SHA of Codeman's `main` branch, at or after that plan ([choose Codeman's commit](setup.md#choose-codemans-commit)).
2. **Add `CODEMAN_KEY_ENCRYPTION_SECRET`** first, if the old name is all you have ([secret renamed](#secret-renamed)). These templates pass only the new name.
3. **Copy both templates again** from that commit, keeping the steps you added to the `agent` job.

From then on, a new version of Codeman is a change of the variable. Copy the templates again only when a job fails saying the files' [template version](../development/guide.md#template-version) is not the one Codeman expects.

#### How to verify

Run Codeman by hand, as in [check the setup](setup.md#6-check-the-setup). Its table lists the errors of a wrong `CODEMAN_COMMIT_SHA`.

### The dispatch reads the default branch

- **Since:** 2026-10-15, `e26a8c9`; fixed on 2026-10-28, `e0370fd` ([plan](../plans/2026-10-28-dispatch-on-the-default-branch-read-by-rest.md)).
- **Who is affected:** each repository of the pool, whose batches take tasks of its other repositories.
- **Breaking:** only the dispatches. The template version does not change: files copied before keep running, and only their dispatches fail.

The `dispatch` job's App token has `actions: write` and `metadata: read`. Without `--ref`, `gh workflow run` reads the target repository's default branch through GraphQL, which that token cannot. Every dispatch to another repository of the pool fails with "Resource not accessible by integration (repository.defaultBranchRef)".

`e26a8c9` added `metadata: read` to the token, which did not fix it. The `dispatch` job now reads the default branch through REST, which `metadata: read` allows, and passes it to gh as `--ref`.

#### What to do

Copy `codeman.yml` again in each repository of the pool, from a commit at or after `e0370fd`. The token asks for no new permission, so the App's installations approve nothing.

#### How to verify

In a run whose batch takes another repository's tasks, the `dispatch` job succeeds.

### Agent time in the settings

- **Since:** 2026-10-28, `50c9a5a` ([plan for configurable agent time](../plans/2026-10-28-configurable-agent-time-and-wrap-up-after-timeout.md)).
- **Who is affected:** every installation: the templates are version 2.
- **Breaking:** yes. Until the templates are copied again, every job fails saying the files are template version 1.

The agent's time is now the `agent-minutes` setting, and the `agent` job's timeout follows it ([agent time](../settings/reference.md#agent-time)). `codeman-task.yml` no longer passes `agent-minutes` to the agent step, and its `agent` job's `timeout-minutes` comes from `select`.

#### What to do

1. **Copy both templates again**, keeping the steps you added to the `agent` job.
2. **If your copy of `codeman-task.yml` changed `agent-minutes`**, or the `agent` job's `timeout-minutes`, write the time as `agent-minutes` in `.codeman/settings.yml` or the organization's settings instead.

#### How to verify

The `agent` step's log says "Running … for up to N minutes", N being your `agent-minutes`.

### Release assets reach the agent

- **Since:** 2026-11-26, in `50c20d2` ([plan for release assets](../plans/2026-11-26-download-attachments-from-releases.md)).
- **Who is affected:** private repositories whose issues attach files that are not images. GitHub does not let workflows download those.
- **Breaking:** no. The templates do not change: the `agent` job's `contents: read` reads releases.

Each agent run also downloads the release assets linked in the issue and the maintainers' comments, and every asset of a linked release. When GitHub refuses an issue's attachment, the run comment says why, and points to releases ([give files through a release](../tasks/attachments.md#give-files-through-a-release)).

#### What to do

Nothing. On a private repository, give the agent files that are not images through a published release.

#### How to verify

On a private repository, publish a prerelease with a small CSV file, and link the release in a task's issue. The `agent` job's log lists the file under **Download the attachments**, and the agent finds it in `.codeman/attachments/`.

### Attachments reach the agent

- **Since:** 2026-11-26: template version 4 in `6b20bf5` ([plan for the issue's attachments](../plans/2026-11-26-give-the-agent-the-issue-attachments.md)).
- **Who is affected:** every installation: the templates are version 4.
- **Breaking:** yes. Until the templates are copied again, every job fails saying the files are template version 3.

Each agent run downloads the files maintainers attach to the issue, its comments and reviews, into `.codeman/attachments/` ([attachments](../tasks/attachments.md)). The `agent` job's `GITHUB_TOKEN` now also reads issues and pull requests, and `codeman.yml` grants `codeman-task.yml` those two permissions. Five optional settings bound the downloads; their defaults need nothing set ([settings](../settings/reference.md#attachments)).

#### What to do

1. **Copy both templates again**, keeping the steps you added to the `agent` job.
2. **To turn downloads off**, set `max-attachments: 0` in `.codeman/settings.yml` or the organization's settings.

#### How to verify

Attach a small CSV file to a task's issue, on a public repository; on a private one, attach an image. The `agent` job's log lists it under **Download the attachments**, and the agent finds it in `.codeman/attachments/`.

### Each task starts its next run

- **Since:** 2026-11-27: template version 5 in `02960fb` ([plan to start a task's next run when it finishes](../plans/2026-11-27-start-a-tasks-next-run-when-it-finishes.md)).
- **Who is affected:** every installation: the templates are version 5. In a [pool of organizations](../glossary.md#pool-of-organizations), every repository of every member moves together, as `CODEMAN_COMMIT_SHA` does.
- **Breaking:** yes. Until the templates are copied again, every job fails saying the files are template version 4.

A task's next run starts when its own jobs end, not when the slowest task of its workflow run ends. So a task no longer waits for unrelated tasks, and a pod kept for its next stage is still warm when it comes back ([runs at once](../runs/runs-and-jobs.md#runs-at-once)).

| | Before | Now |
| --- | --- | --- |
| Runs of a repository | One at a time: `codeman.yml`'s group `codeman` | Several at once: one `select` at a time (`codeman-select`), and each task's jobs in a group of their own (`codeman-task-<number>`) |
| What keeps two runs off one task | The group | A [claim](../runs/runs-and-jobs.md#claims) in the backend, `organizations/{owner}/claims/`, written by `select` and ended by `release-pod` |
| A task's next run | `next-run` in `codeman.yml`, once every task of the run ended | `next-run` in `codeman-task.yml`, once the task's own jobs ended |
| `release-pod` | Only after a run whose task kept a pod | After every task: it ends the claim |
| A pod the task kept, when the task does not go on | Terminated when no other task held it | Handed over to the pool's ready tasks that a batch on its key takes now, with a pool keep lease, and the task's `next-run` starts the run that forms their batch ([handing a pod over](../runs/batches.md#handing-a-pod-over)). |
| `codeman-chain-` artifacts | Marked the tasks that moved | Gone: each task's `next-run` reads its `apply`'s output |
| The tasks a run takes | Its cap | Its cap, less the tasks other runs of the repository claim |
| Permissions | `codeman.yml` granted `codeman-task.yml` `actions: read` | `actions: write`, which only `next-run` asks for |

The backend needs no change: the claims are a new collection of the same database, which the jobs' service account already reaches.

#### What to do

Upgrade every repository of the pool together, between runs:

1. **Wait until no run is in progress** in any repository of the pool ([check that no run is in progress](backend-maintenance.md#check-that-no-run-is-in-progress)). Older runs claim nothing, so a newer `select` would not know which tasks they work on.
2. **Set `CODEMAN_COMMIT_SHA`** to the new commit in every member of the pool together ([pool](pool.md#add-an-organization)).
3. **Copy both templates again** in every repository, keeping the steps you added to the `agent` job. If your copy of `codeman.yml` changed `next-run`, make the same change to `next-run` in `codeman-task.yml`.
4. **Check it.** Run Codeman by hand, as in [check the setup](setup.md#6-check-the-setup): `select` passes.

#### How to verify

- In the Actions tab, each task of a run ends with `#<number> / Release` and, when it moved, `#<number> / Next run`, which starts the next run while the run's other tasks still work.
- While a task's jobs run, **Firestore → Data** shows its claim under `organizations/<owner>/claims`; once they end, it is gone.
- A `select` that runs meanwhile logs "#<number> is claimed by run <ID> until <time>: left to it."

To roll back, set the older commit and copy its templates between runs. Older versions do not read the claims; those left behind stay, unread.

### Pods go to the runs that will use them

- **Since:** 2026-11-28, `6e5a22c` ([plan for keeping pods only for runs that will use them](../plans/2026-11-27-keep-pods-only-for-runs-that-will-use-them.md)).
- **Who is affected:** pod profiles.
- **Breaking:** no. It is part of template version 5, released with [each task starts its next run](#each-task-starts-its-next-run): copying the version 5 templates brings both.

| | Before | Now |
| --- | --- | --- |
| A kept pod whose task does not go on | Terminated when no other task held it | Handed over to the pool's ready tasks that a batch on its key takes now, under a pool keep lease of 15 minutes ([handing a pod over](../runs/batches.md#handing-a-pod-over)) |
| `release-pod`'s outputs | `wanted` | Also `handed-over`, on which `next-run` starts the run that forms the takers' batch |
| A later profile's live pod with a free seat | Used only when the earlier profiles could not serve | Comes before a new pod of an earlier profile ([warm pods first](../settings/profiles.md#warm-pods-first)) |
| A live pod whose leases all expired | Its seats counted in `select` until a sweep ended it | Left out |

#### What to do

Nothing, beyond the version 5 templates. When the profiles' order means quality rather than price, add `warm-pods: in-order` to the organization's settings (`CODEMAN_SETTINGS`).

#### How to verify

- A `release-pod` that hands a pod over logs "Handed pod <ID> to <owner>/<name>#<number> of profile `<name>`", and the task's `Next run` job runs.
- A `select` that chooses a warm pod logs "chose the warm pod <ID> of profile `<later>` rather than creating one for profile `<earlier>`."

### Codeman's workflows pinned by SHA

- **Since:** 2026-11-30: template version 6 in `4bfb317` ([plan to run Codeman's jobs from its own workflows](../plans/2026-11-30-run-codemans-jobs-from-its-own-workflows.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md), decisions 1 to 3).
- **Who is affected:** every installation: the templates are version 6. In a [pool of organizations](../glossary.md#pool-of-organizations), every repository of every member moves together, and so does every repository that uses the same backend.
- **Breaking:** yes. Files of version 5 keep running the commit in `CODEMAN_COMMIT_SHA`. Pointed at a commit since this change, their jobs fail at once, saying the files are template version 5.

Codeman's jobs move into reusable workflows of Codeman's own repository, which your files call ([runs and jobs](../runs/runs-and-jobs.md)). What tasks do does not change.

| | Before | Now |
| --- | --- | --- |
| Codeman's jobs | In your `codeman.yml` and `codeman-task.yml` | In Codeman's `select.yml` and `task.yml`, which your files call |
| Your files | Every job, its permissions and its secrets | `codeman.yml`: the triggers, the permissions, a call to `select.yml` and the `task` matrix. `codeman-task.yml`, the [pipeline](../glossary.md#pipeline): a call to `task.yml` |
| [Codeman's commit](../glossary.md#codemans-commit) | The `CODEMAN_COMMIT_SHA` variable | The SHA after the `@` of both calls, the same in both files ([Codeman's commit](../runs/runs-and-jobs.md#codemans-commit)) |
| The commit check | In your files, on the variable | In Codeman's workflows, on their own commit; also one commit per run, and a warning for a tag or branch |
| Steps you added to the `agent` job | Ran in it, outside the sandbox | A composite action of the repository's own, named by the pipeline's `setup`, run from the default branch before the jail; Codeman drops the agent's changes to it ([the repository's setup action](../runs/agent.md#the-repositorys-setup-action)) |
| The runner | Yours to change in `runs-on` | The `agent` job's: the pipeline's `runner`, `ubuntu-26.04` by default, checked first by `check-runner` ([what the runner needs](../runs/agent.md#what-the-runner-needs)). The other jobs' stay on `ubuntu-26.04` |
| The backend's condition | `workflow_ref` is `codeman.yml` on the default branch | Also: `job_workflow_ref` starts with `codenergy-dev/codeman/.github/workflows/`, so only Codeman's own jobs reach the backend |
| Job names | `Select tasks`, `#1 / Open key` | `Codeman / Select tasks`, `#1 <title> / Codeman / Open key` |

#### What to do

Upgrade every repository of the pool, and of the backend, together, between runs. The new files work with the old condition, but the new condition refuses the old files' jobs: tighten it last.

1. **Wait until no run is in progress** in any repository that uses the backend ([check that no run is in progress](backend-maintenance.md#check-that-no-run-is-in-progress)).
2. **Choose and check the commit**, as in [choose Codeman's commit](setup.md#choose-codemans-commit):

   ```sh
   SHA=<the new commit>
   gh api "repos/codenergy-dev/codeman/compare/main...$SHA" --jq .status   # identical or behind
   ```

3. **Copy both templates again** from that commit, in each repository, and **pin it** in both files ([add the workflow files](setup.md#add-the-workflow-files)):

   ```sh
   sed -i.bak "s/<codeman-commit-sha>/$SHA/" .github/workflows/codeman.yml .github/workflows/codeman-task.yml
   rm .github/workflows/codeman.yml.bak .github/workflows/codeman-task.yml.bak
   ```

   Move the steps you added to the `agent` job into a composite action of the repository's own, such as `.github/actions/codeman-setup/action.yml` with `runs: using: composite`, on the default branch, and set `setup:` to its folder in `codeman-task.yml`. If your `agent` job ran on another runner, set `runner:`. Commit both files to the default branch.
4. **Delete `CODEMAN_COMMIT_SHA`**, in the organization and in any repository that had its own ([gh variable delete](../web/github-cli/gh-variable-delete.md)). Nothing reads it any more.

   ```sh
   gh variable delete CODEMAN_COMMIT_SHA --org <organization>
   gh variable delete CODEMAN_COMMIT_SHA --repo <organization>/<repository>   # where one exists
   ```

5. **Check it.** Run Codeman by hand, as in [check the setup](setup.md#6-check-the-setup): `Codeman / Select tasks` passes.
6. **Tighten the backend's condition**, once per backend, between runs. Map `job_workflow_ref` and require it, with the names and variables of [backend maintenance](backend-maintenance.md#where-to-run-the-commands), following [change the attribute condition](backend-maintenance.md#change-the-attribute-condition):

   ```sh
   gcloud iam workload-identity-pools providers describe github --project="$PROJECT_ID" \
     --location=global --workload-identity-pool=codeman \
     --format='value(attributeCondition)' > condition-before.txt
   CONDITION="$(cat condition-before.txt) && assertion.job_workflow_ref.startsWith('codenergy-dev/codeman/.github/workflows/')"
   gcloud iam workload-identity-pools providers update-oidc github --project="$PROJECT_ID" \
     --location=global --workload-identity-pool=codeman \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.repository_owner_id=assertion.repository_owner_id,attribute.workflow_ref=assertion.workflow_ref,attribute.job_workflow_ref=assertion.job_workflow_ref" \
     --attribute-condition="$CONDITION"
   ```

   Then run Codeman by hand again: `select` passes. If it fails, put `condition-before.txt` back, as in step 6 of that procedure.

#### How to verify

- The Actions tab names the jobs `Codeman / Select tasks` and `#<number> <title> / Codeman / Open key`, and the log of `Check Codeman's commit` shows no warning.
- The provider's `describe`, with `--format='yaml(attributeMapping)'`, lists `attribute.job_workflow_ref: assertion.job_workflow_ref`, and its condition ends with the `startsWith` clause.

To roll back, between runs: put the old condition back first, which admits the old files' jobs; then copy the older commit's templates, and set `CODEMAN_COMMIT_SHA` to that commit again.

### The task pipeline

- **Since:** 2026-11-30: template version 7 and record version 3 in `8de1f7c` ([plan to run the task pipeline](../plans/2026-11-30-run-the-task-pipeline.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md), decisions 1, 5 and 6).
- **Who is affected:** every installation: the templates are version 7, and every task in flight. In a [pool of organizations](../glossary.md#pool-of-organizations), every member moves together.
- **Breaking:** yes. Files of version 6 call `task.yml`, which this commit no longer has: their runs fail at their start. Tasks whose [record](../glossary.md#task-record) is from before this change wait for a maintainer.

`codeman-task.yml` becomes the [pipeline](../tasks/pipeline.md) Codeman runs: one node per stage, each a call to Codeman's `stage.yml`, which `select` reads from the default branch.

| | Before | Now |
| --- | --- | --- |
| `codeman-task.yml` | One job, calling `task.yml` | One node per stage, calling `stage.yml`, with the triggers in `entry`; the secrets and permissions once, with YAML anchors |
| What `select` reads | The settings | Also `codeman.yml` and the pipeline, which it checks ([what Codeman enforces](../tasks/pipeline.md#what-codeman-enforces-and-what-it-teaches)) |
| Recording answers, accepting workflows | The task's jobs, in the pipeline | `select.yml`'s `settle` job |
| `setup` and `runner` | Inputs of the pipeline's one job | Inputs of each node: set them on the nodes that need them |
| Job names | `#1 <title> / Codeman / Open key` | `#1 <title> / code / Open key`, and a `Start` job per node |
| The task record | Version 2: `stage`, `route`, `handoff`, `runs`, `reviewRounds`, `reports` | Version 3: each node's status, outputs and runs, and the leg's `next` ([stages](../tasks/stages.md#runs-in-a-row)) |
| `max-runs` | Two counts: a stage's runs in a row, review's rounds | One count per node: review's rounds and its unfinished runs count together |
| `/codeman continue` on a done task | Ran the code stage | Starts the `decisions` entry: the routing agent |

#### What to do

1. **Wait until no run is in progress**, in every repository of the pool ([check that no run is in progress](backend-maintenance.md#check-that-no-run-is-in-progress)).
2. **Copy both templates again** from the new commit, and pin it, as in step 3 of [Codeman's workflows pinned by SHA](#codemans-workflows-pinned-by-sha). Set `setup:` and `runner:` again, on each node whose agent needs them, such as `code` and `test`. Add the jobs you had added to the pipeline between the nodes they belong to.
3. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and logs no error about the pipeline.
4. **Move the tasks in flight.** A task whose record is from before this change says so on its status comment, and waits. For each one, either:
   - comment `/codeman replan <what to change>`: Codeman plans it again with a new record, on the same branch; its decisions start at 1;
   - or remove its state label: the next run plans it from the start.

   Tasks that are `new`, or `codeman:done` with their pull request merged, need nothing.

#### How to verify

- The Actions tab shows, for each task of a run, its nodes, `plan` to `review`; all but one are idle, with only their `Start` job.
- A task's status comment no longer says that its record is from an older version.

To roll back, between runs: copy the older commit's templates, and pin it. Tasks planned since this change hold a version 3 record, which older commits do not read: replan them there.

### Several stages per run

- **Since:** 2026-12-01, from `4a24cc9` ([plan to run several stages per run](../plans/2026-11-30-run-several-stages-per-run.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md), decision 11).
- **Who is affected:** every installation. In a [pool of organizations](../glossary.md#pool-of-organizations), every member moves together: a claim written by an older commit has no leg, which a node of this one reads as another run's.
- **Breaking:** no. The templates stay version 7.

A run now goes through the task's [leg](../glossary.md#leg), one node after another, until a node stops the flow ([several stages per run](../tasks/pipeline.md#several-stages-per-run)).

| | Before | Now |
| --- | --- | --- |
| A run of a task | One node, the resume point | Every node of the leg, from the resume point, until a gate, `blocked`, `partial`, `changes` or done |
| A later node's profile | Chosen by the next run's `select` | Chosen by the node's `start`, with `select`'s rules; without a seat, the leg stops there, and the next run resumes it ([admission](../tasks/pipeline.md#admission)) |
| Each node's `start` | A shell step, no token | A Codeman job: an OIDC token, an App token that reads the task and sets its label, `actions: write` for the next run |
| Answers and accepts | The task went on in the next run | It goes on in the same run, at the node their outcome resumes it at |
| The claim | Ended by the working node | Records the leg; ended by its last node |
| Ledger runs of later nodes | — | `{workflow run}-{attempt}-{stage}-{task}` |

#### What to do

1. **Wait until no run is in progress**, in every repository of the pool ([check that no run is in progress](backend-maintenance.md#check-that-no-run-is-in-progress)).
2. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both, as in step 3 of [Codeman's workflows pinned by SHA](#codemans-workflows-pinned-by-sha), without copying the templates. Each node's permissions, `&permissions` in the template, already grant `start` its `id-token: write` and `actions: write`; a pipeline that narrowed a node's permissions grants them back.
3. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and a task that goes on shows several nodes working in one run.

#### How to verify

- A task's run shows, after its first node, `Start` logs such as `#12's code node is admitted, with model …` or the reasons its leg stopped.
- The panel of a task whose next stage's profile is busy says it waits for that profile, as before.

To roll back, between runs: pin the older commit again.

### Team mode

- **Since:** 2026-12-04, from `963f66b` ([plan for team mode](../plans/2026-12-02-team-mode.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md), decision 7).
- **Who is affected:** every installation, which may now use teams; a pipeline with a stage of its own called `merge`, which `select` now refuses, since that name is the merge agent's.
- **Breaking:** no, but for a stage of the repository's own called `merge`. The templates stay version 7, and the default pipeline is unchanged: the team node is shown commented out.

A pipeline can now run several stages at once, each by its own agent, with a merge agent that integrates their commits and a chat between them ([teams](../tasks/teams.md)).

| | Before | Now |
| --- | --- | --- |
| `team.yml` | Refused as not available yet | [Team nodes](../tasks/teams.md#declaring-a-team): `team`, `stages` |
| Stages | Eight | Also [`merge`](../tasks/teams.md#the-merge-agent), the merge agent's, which only teams run |
| A stage node's outputs | `status`, `result` | Also `stages`: the route's choice, for a [dynamic team](../tasks/teams.md#dynamic-teams) |
| `concurrency` off pods | Counts the open runs of a profile | Counts the tasks with an open run: the same outside teams, where a task has one run open at a time |
| The task record | — | A team node's `members`, each member's status; the record stays version 3 |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **To use a team**, uncomment the template's `build` node, remove the nodes of its members, and make the next node need it ([declaring a team](../tasks/teams.md#declaring-a-team)).
3. **Size the pods**, if a team's profile runs on one: its agents share one pod, and requests beyond its parallel requests wait. Raise `num-parallel` or `max-num-seqs` against `context-length` or `max-model-len` as the team page shows ([calibrating a pod for a team](../tasks/teams.md#calibrating-a-pod-for-a-team)). `concurrency` needs no change: it counts instances, and a team counts once.
4. **Rename a stage of your own called `merge`**, if you have one: its node's `stage` and its file, `.codeman/stages/merge.md`, which would otherwise become the merge agent's instructions.
5. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and the team's `Start` logs which agents it admitted.

To roll back, between runs: remove the team nodes, put back the nodes of their members, and pin the older commit again. A task left with a team's label, `codeman:<team>`, goes back to a state of Codeman's by hand.

### Checks and hooks

- **Since:** 2026-12-02, from `eb60a5c` ([plan for checks around the agent](../plans/2026-12-01-checks-around-the-agent.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md)).
- **Who is affected:** every installation, which may now use them.
- **Breaking:** no. The templates stay version 7. The default pipeline is unchanged: the new nodes and inputs are shown commented out.

A pipeline can now check a task without an LLM, skip nodes, resolve conflicts with a real merge, and run the repository's commands around an agent ([checks and hooks](../tasks/checks-and-hooks.md)).

| | Before | Now |
| --- | --- | --- |
| `check.yml` | Refused as not available yet | [Check nodes](../tasks/checks-and-hooks.md#check-nodes): `merge`, `ci`, `run` |
| A node's `with` | No `when` | `when`, on every node but one that lists an `entry` |
| A stage node's `with` | — | `before`, `after`, `after-attempts`, `hook-minutes` |
| The fix pass | Once, for the output and the changes | Also for failing `after` hooks, up to `after-attempts` passes, and for conflict markers |
| Stages | Seven | Also [`resolve-conflicts`](../tasks/checks-and-hooks.md#resolve-conflicts), which a pipeline places |
| `templates/codeman.yml` | — | Grants `checks: read` and `statuses: read`, which a `ci` check's job asks for |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Before adding a check node**, add `checks: read` and `statuses: read` to the top `permissions` of `codeman.yml`, as the template now has, and give the node's job the permissions the template's commented `merge-check` shows: GitHub refuses a run whose called jobs ask for more than their caller grants.
3. **To use them**, uncomment the template's `merge-check` and `resolve-conflicts` nodes and make `web` need `resolve-conflicts`, or add a node's `before` and `after` hooks ([checks and hooks](../tasks/checks-and-hooks.md)).
4. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and a check node's `Start` logs whether it works.

To roll back, between runs: remove the check nodes, `when` and the hooks, and pin the older commit again. A task left with `codeman:resolve-conflicts` goes back to a state of Codeman's by hand.

### Stage instructions as Markdown

- **Since:** 2026-12-01, from `94669e3` ([plan for stage instructions as Markdown](../plans/2026-12-01-stage-instructions-as-markdown.md), [umbrella plan](../plans/2026-11-29-declare-the-task-pipeline.md), decision 4).
- **Who is affected:** every installation; above all a repository that already has files under `.codeman/stages/` on its default branch, which now override Codeman's stages of the same names.
- **Breaking:** no. The templates stay version 7, and a pipeline without files of its own runs Codeman's built-in stages, whose texts moved from code to [`stages/`](../../stages/code.md) unchanged.

Each stage's instructions are now a Markdown file with a contract ([stage instructions](../tasks/stage-instructions.md)).

| | Before | Now |
| --- | --- | --- |
| A stage's text | Code of Codeman | `stages/<name>.md` of Codeman, or the repository's `.codeman/stages/<name>.md`, or a node's `instructions` |
| A node's `stage` | One of Codeman's seven | Any stage with instructions; the repository's own stages may come after review |
| A node's `with` | `task`, `stage`, `entry`, `setup`, `runner` | Also `instructions` and `changes` |
| The output's shape in a stage's prompt | Every field and status of every stage | The fields and statuses its contract allows, and its declared outputs |
| A node's `result` | Its report, the route's choice | Also its declared outputs |
| A profile's `stages` | Codeman's seven names | Any stage's name; `select` warns of one the pipeline has no node for |
| The log, the panel, each run comment | — | Where the stage's instructions came from, with the file's blob SHA |

#### What to do

1. **Look under `.codeman/stages/`** on the default branch: a file there named after one of Codeman's stages now replaces its text. Remove it, or add `extends: codeman/<name>` to keep Codeman's text and add yours ([stage instructions](../tasks/stage-instructions.md#the-contract)).
2. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both, without copying the templates.
3. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and logs one line per node, such as ``The code stage's instructions: Codeman's built-in `stages/code.md` (blob …).``

To roll back, between runs: pin the older commit again, and move any task left in a stage of your own back to a state of Codeman's by hand.

### Runner label moved to Ubuntu 26.04

- **Since:** 2026-11-25, `2a7af34` ([review of Ubuntu 26.04](../plans/2026-11-05-review-codeman-on-ubuntu-26-04.md)).
- **Who is affected:** every installation, whose templates say `runs-on: ubuntu-24.04`, or `ubuntu-latest` from before the [label was pinned](#runner-label-pinned).
- **Breaking:** no. Jobs keep running on Ubuntu 24.04 until the label changes.

Codeman's sandbox has been reviewed on Ubuntu 26.04, so the templates now name `ubuntu-26.04`.

#### What to do

Change every `runs-on` in your copies of `codeman.yml` and `codeman-task.yml` to `runs-on: ubuntu-26.04`, or `ubuntu-26.04-arm` on arm64 ([setup](setup.md#what-you-need)), or copy both templates again, keeping the steps you added to the `agent` job. The template version does not change.

#### How to verify

Each job's **Set up job** step lists `Image: ubuntu-26.04` under **Runner Image**.

### Runner label pinned

- **Since:** 2026-11-05, `f54a771` ([review of Ubuntu 26.04](../plans/2026-11-05-review-codeman-on-ubuntu-26-04.md)).
- **Who is affected:** every installation whose templates say `runs-on: ubuntu-latest`.
- **Breaking:** no. Jobs keep running, but on a system Codeman's sandbox has not been reviewed on.

GitHub moves `ubuntu-latest` to Ubuntu 26.04 by 2026-11-19. Codeman's sandbox has been reviewed on Ubuntu 24.04 only, so the templates now name `ubuntu-24.04`.

#### What to do

Change every `runs-on: ubuntu-latest` in your copies of `codeman.yml` and `codeman-task.yml` to `runs-on: ubuntu-24.04`, or copy both templates again, keeping the steps you added to the `agent` job. The template version does not change.

#### How to verify

Each job's **Set up job** step lists `Image: ubuntu-24.04` under **Runner Image**.

### Salad pods, and the hosts of a pod

- **Since:** 2026-10-29: `hosts` and `priority` in `190f93f`, the `salad-pod` provider and template version 3 in `cff2d2a` ([plan for Salad pods](../plans/2026-10-29-add-salad-pods.md)).
- **Who is affected:** every installation: the templates are version 3. Pods change only with the new settings.
- **Breaking:** yes. Until the templates are copied again, every job fails saying the files are template version 2.

The templates pass the key jobs Salad's key and variables, for the new `salad-pod` provider ([Salad](salad.md)). Pods gain `hosts`, the kinds of host they may run on, and `priority` ([hosts](../settings/providers.md#hosts)). `hosts` defaults to `[secure]`, so Runpod pods stay on Secure Cloud, with the same [pod settings](../glossary.md#pod-settings) as before.

#### What to do

1. **Copy both templates again**, keeping the steps you added to the `agent` job.
2. **To use Salad**, add the secret `CODEMAN_SALAD_API_KEY` and the variables `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`, and allow `hosts: [community]` in the settings files ([Salad](salad.md)).

> [!IMPORTANT]
> `salad-pod` refuses the pod images pinned before it, which cannot serve on Salad. It works once a later commit pins images built from `cff2d2a` or after ([Salad's pod images](salad.md#pod-images)).

#### How to verify

`select` passes. A new Runpod pod's `open-key` log reads `Created pod <id> with <gpu>, at …`, as before. Only a pod outside the default `hosts` adds `on community hosts`.

## Backend

### GPU batches across repositories

- **Since:** 2026-10-13 to 2026-10-14, `3ea1e27` to `f2c2a74` ([plan for GPU batches across repositories](../plans/2026-10-13-gpu-batches-across-repositories.md)).
- **Who is affected:** every repository. Steps 1 and 5 matter most with pod profiles.
- **Breaking:** yes. Older and newer versions do not share pods, and the backend's layout changes.

A profile's count is now the size of a [batch](../glossary.md#batch). On a pod, a batch may take tasks of the organization's other repositories, and of a [pool](../runs/batches.md#pools)'s organizations.

> [!WARNING]
> Upgrade every repository of every member of the pool together, while no pod runs. An upgraded `open-key` terminates the organization's pods created by older versions, which no registry reads any more.

What moves in the backend ([data layout](../backend/data-layout.md)):

| Data | Now | Before |
| --- | --- | --- |
| Pods, Serverless endpoints' runs | `pools/{pool}/` | `organizations/{owner}`: `pods`, `endpoints` |
| The [board](../glossary.md#board), the batches | `pools/{pool}/` | — |
| The [cache of fits](../glossary.md#cache-of-fits) | `contexts/` | `organizations/{owner}`: `contexts` |
| Runs and events | `organizations/{owner}`, unchanged | `organizations/{owner}` |

- The older `pods`, `contexts` and `endpoints` of each organization stay as history, unread. The exception: the organization's month still counts its older pods' [untracked time](../glossary.md#untracked-time).
- The first pod of each settings searches its context again.

#### What to do

Upgrade in this order:

1. **Every repository at once, with no live pod.** Wait until no pod runs, as Runpod's console shows, before the first upgraded run. Upgrade every repository of every member of the pool together.
2. **The App's Actions permission**: read and write, approved in each installation ([setup](setup.md#1-register-the-github-app)). An App created before batches has Actions read-only: change it to read and write, then approve the new permission in each installation (**Settings → GitHub Apps → Codeman → Review request**). Until then, a `dispatch` leg fails, and the batch runs smaller ([changing an App's permissions](../web/github/modifying-a-github-app-registration.md#changing-the-permissions-of-a-github-app)).
3. **Both workflow files**, copied again in each repository. `codeman.yml` gains:
   - the `issues` trigger;
   - the concurrency group of skipped runs;
   - the `batch` input;
   - the `dispatch` job.

   Create the `codeman` label if a repository lacks it.
4. **Counts.** A planning task and code tasks are no longer counted together. In the [profiles' example](../settings/profiles.md#example), 1 planning task and 3 code tasks now run the code tasks on `mig` (3), not on the profile named `parallel-tasks` (4). A profile whose count was meant as the whole run's needs another look.
5. **A pool of organizations**, optionally: [a pool of organizations](pool.md).

#### How to verify

- After the first upgraded run, **Firestore → Data** shows `pools/<pool ID>`. The pool's ID is the organization's login in lowercase, or the members' logins sorted and joined by `+` ([`src/pool.ts`](../../src/pool.ts)).
- Each repository has the label: `gh api repos/<owner>/<repository>/labels/codeman` answers.
- In a pool, `select`'s log says `Pool <pool ID>: batches with the repositories of <members>.`

### Backend mapping gains repository_id

- **Since:** 2026-10-14, `c4da7e2` ([plan for the backend's condition and maintenance](../plans/2026-10-14-backend-condition-and-maintenance.md)).
- **Who is affected:** backends set up before, which move to the condition that lists repositories.
- **Breaking:** no. Nothing changes in settings or workflow files.

The installation's [Workload Identity provider](../glossary.md#workload-identity-provider) also maps `attribute.repository_id=assertion.repository_id`, so that an [attribute condition](../glossary.md#attribute-condition) can admit only listed repositories by their IDs ([setup](setup.md#4-set-up-the-backend)). A provider created before maps only `google.subject`, `attribute.repository`, `attribute.repository_owner_id` and `attribute.workflow_ref`. It keeps working with its condition, and needs no change while it admits any repository of the organization.

#### What to do

A condition may use only fields the mapping maps ([attribute condition](../web/google-cloud/configure-workload-identity-federation-with-deployment-pipelines.md#define-an-attribute-condition)). To move to the listed-repositories condition:

1. Read the mapping, with the names and variables of [backend maintenance](backend-maintenance.md#where-to-run-the-commands):

   ```sh
   gcloud iam workload-identity-pools providers describe github --project="$PROJECT_ID" \
     --location=global --workload-identity-pool=codeman --format='yaml(attributeMapping)'
   ```

2. If it has no `attribute.repository_id`, pass the installation's whole mapping with `--attribute-mapping` in the same `update-oidc` that sets the new condition ([change the attribute condition](backend-maintenance.md#change-the-attribute-condition), step 4).

#### How to verify

The same `describe` lists `attribute.repository_id: assertion.repository_id`.

## Pods

### Ollama settings on pods

- **Since:** 2026-10-08, `91600ce` to `c983069` ([plan for Ollama settings](../plans/2026-10-08-ollama-settings.md)). On pods, from `df7b528` (2026-10-14), the first pinned image that applies them.
- **Who is affected:** pod profiles with an `ollama:` block.
- **Breaking:** no.

A profile's `ollama:` block sets the [engine](../glossary.md#engine)'s variables on its pods ([Ollama settings](../settings/ollama.md)).

- The settings are part of the [pod settings](../glossary.md#pod-settings), only when there are some. Pods without them keep the settings they had, so their tasks go on sharing them.
- The images pinned before `df7b528` cannot apply them. On those versions, a run with Ollama settings stops before any pod is created ([Ollama's pod images](../settings/ollama.md#pod-images)).

#### What to do

Nothing. To use Ollama settings, run a version at or after `df7b528`.

#### How to verify

A run with an `ollama:` block gets a pod, and `open-key` logs its [fit](../glossary.md#fit): `Pod <ID> serves <model> with <N> parallel request(s) and a context of <N> tokens…, wholly on the GPU; …`.

### Pods fit the GPU

- **Since:** 2026-10-13, `2429c0d` to `95962c0` ([plan for fitting Ollama to the GPU](../plans/2026-10-13-fit-ollama-to-the-gpu.md)). On pods, from `df7b528` (2026-10-14), the first pinned image built since.
- **Who is affected:** pod profiles.
- **Breaking:** no. Settings need no change.

Once the pinned [pod image](../glossary.md#pinned-pod-image) is one built since the plan, a pod:

- serves as many requests at once as its profile's tasks;
- takes the largest context that fits its GPU, instead of the model's own;
- fails to start when the model does not fit wholly on the GPU ([memory](../settings/ollama.md#memory)).

#### What to do

Check two things:

- An `ollama:` block written only to match the profile's count, such as `num-parallel: 4` in a `tasks: 4` profile, can go.
- A pod profile with `min-tasks` alone, or none of the counts while another profile has `min-tasks` alone, serves up to 10 requests at once ([parallel requests](../settings/ollama.md#parallel-requests)). Give it a `max-tasks`, or `num-parallel` in its `ollama:` block, when its GPU cannot hold their caches.

#### How to verify

`open-key` logs the fit: `Pod <ID> serves <model> with <N> parallel request(s) and a context of <N> tokens…, wholly on the GPU; …`.

### vLLM on pods

- **Since:** 2026-10-13, `513f4d9` ([plan for vLLM on pods](../plans/2026-10-13-vllm-on-pods.md)). The first vLLM image is pinned in `df7b528` (2026-10-14).
- **Who is affected:** pod profiles that use `engine: vllm`, or a layer that changes engine; and a `pod-image` input.
- **Breaking:** no. Nothing changes for Ollama pods: their settings, [pod settings](../glossary.md#pod-settings) and environment stay as they were.

A pod can serve a Hugging Face model with vLLM (`engine: vllm`, [vLLM settings](../settings/vllm.md)).

#### What to do

Check three things:

- **Pod images.** Codeman's images are now one per engine, `codeman-ollama` and `codeman-vllm`, pinned in `POD_IMAGES` (`src/inference/images.ts`) instead of `POD_IMAGE`. A version that pins no vLLM image yet, before `df7b528`, stops runs with `engine: vllm` before any pod is created. A `pod-image` input still overrides the Ollama image only. Since [official images](#pods-start-from-official-images), `ENGINE_RELEASES` pins the engines' official images instead.
- **Layers that change engine.** A layer or profile that names another `engine` leaves out the block of the engine it inherits, as one that names another provider leaves out its settings ([provider settings across layers](../settings/provider-settings-across-layers.md)).
- **The model.** With `engine: vllm`, `model` is a Hugging Face ID of a public model, not gated, with safetensors weights, such as `unsloth/Qwen3.8-27B-NVFP4`, not an Ollama name. The `vllm` block needs the model's `tool-call-parser`.

#### How to verify

A run with `engine: vllm` gets a pod, and `open-key` logs `Pod <ID> serves <model> with vLLM, <N> parallel request(s) and a context of <N> tokens…`.

### A spent pod waits for its close

- **Since:** 2026-10-15, `ca7f3e8` ([plan for keeping a spent pod for its close](../plans/2026-10-15-keep-a-spent-pod-for-its-close.md)). The gateway's part, on pods from `c69ea45` (2026-10-17).
- **Who is affected:** pod runs.
- **Breaking:** no. Nothing to change in settings or workflow files.

A pod whose runs all spent their budget or went silent stops them and waits for their `close-key`, instead of terminating at once ([pods](../inference/pods.md)).

- That is the gateway's, so it applies with the version of Codeman that pins the pod images published from `e26a8c9`, which contains the change: `c69ea45` (`POD_IMAGES` in `src/inference/images.ts`, [pod images](../development/guide.md#pod-images)).
- Pods on the images pinned before keep terminating at once.
- `close-key`'s retries of `/admin/end`, and its estimate capped at the run's limit, apply to pods on any image.

#### What to do

Nothing.

#### How to verify

Your commit includes `c69ea45`, as in [find your version](#find-your-version).

### Pods start from official images

- **Since:** 2026-10-30 to 2026-10-31, `07994f0` to `9e1182e` ([plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md)).
- **Who is affected:** pod profiles, and a `pod-image` input.
- **Breaking:** no. Settings and workflow files need no change, and the template version stays.

Codeman no longer publishes images of its own ([pod images](../settings/pod-engines.md#pod-images)).

| | Before | Now |
| --- | --- | --- |
| A pod's image | `codeman-ollama` or `codeman-vllm`, by digest | `ollama/ollama` or `vllm/vllm-openai`, by digest |
| Engines | Ollama 0.35.1, vLLM 0.31.0 | Ollama 0.40.10, vLLM 0.32.0 |
| Its gateway | In the image | Downloaded at start, from the commit of the `open-key` that creates the pod, and checked by SHA-256 |
| Before any pod | Nothing | The [release policy](../security/release-policy.md): a block stops the run |
| Pod settings | Without the gateway | With its SHA-256, so a commit with another gateway gets new pods |

The backend gains `releaseChecks/` and the pods' `resolution` ([data layout](../backend/data-layout.md)), with nothing to set up. Pods from before end as usual. New tasks do not join them, since their pod settings differ.

#### What to do

Check three things:

- **Outbound hosts.** If you restrict them, let the key jobs reach `api.osv.dev`, and pods reach `nodejs.org` and `raw.githubusercontent.com` ([what a pod starts from](../security/risks.md#what-a-pod-starts-from)).
- **A `pod-image` input.** It now starts through the bootstrap, so the image must have what that needs, and the release policy does not check it ([an image of your own](../settings/pod-engines.md#an-image-of-your-own)).
- **Codeman's checkout.** A run on a pod must come from a checkout of a full commit SHA, as the templates do. A local build stops before creating a pod.

#### How to verify

A run on a pod logs `The release policy passes ollama 0.40.10 and node 24.22.1.` in `open-key`, and `[bootstrap] Starting the gateway.` in the pod's log.

### A pod's cost by its requests

- **Since:** 2026-12-05, from `fe146ac` ([plan to count a pod's cost by its requests](../plans/2026-12-04-count-a-pods-cost-by-its-requests.md)).
- **Who is affected:** pod profiles, above all pods that several tasks or a team's agents share.
- **Breaking:** no. The templates stay version 7; no setting, secret or variable changes.

A pod's gateway now splits each second by what used it: its requests' processing, its idle time among the tasks that hold it, and the pod's start ([splitting](../inference/pods.md#splitting)). It also holds requests beyond the engine's parallel requests in its own queue, which costs nothing ([the queue](../inference/self-hosted.md#the-queue)).

| | Before | Now |
| --- | --- | --- |
| A shared pod's second | Evenly among the runs on it | To the requests processed in it; when none, evenly among the tasks with a run open, then among each task's runs; before the first run, among the runs that waited for the pod |
| A team's agents on a pod | Each counted as a run, so a team paid a larger part | Each pays its requests; the team pays one task's part of the idle time |
| Requests beyond the parallel requests | Waited in the engine's queue, and counted | Wait in the gateway's queue, and cost nothing |
| A closed pod run in the ledger | `cost` | Also `processingCost`, `idleCost` and `startCost`, which add up to it |
| The spend table and the run comment | — | A note with the inference, idle and start costs and the requests' processing and waiting times; a team's run comment, each agent's |
| `close-key`'s outputs | — | `pod-time`, which Codeman's workflows pass to `apply` |

A pod runs the gateway of the commit that created it, and pods with different gateways never share ([pods](../inference/pods.md#claiming)). So the pods that run when you pin the new commit keep the old split until they end, and the new commit creates its own.

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both, between runs. In a pool, pin it in every member together, so its tasks keep sharing pods.
2. **Read the new note** under a task's spend table after its next pod runs: much idle time means agents that run tools while the GPU waits; much waiting time, too few parallel requests for the agents that share the pod ([where a pod's time went](../budget/spend.md#where-a-pods-time-went)).

To roll back, between runs, pin the older commit again. The ledger's new fields stay, and older versions ignore them.

#### How to verify

After a pod run, its `close-key` log has a line "On its pod, this run spent …", and its run comment a note **Pod time**.

### The preview stage

- **Since:** 2026-12-06, from `2dfc5af` ([plan to add a preview stage](../plans/2026-12-06-add-a-preview-stage.md)).
- **Who is affected:** every installation, which may now use it; above all a pipeline with a stage of its own called `preview`.
- **Breaking:** no. The templates stay version 7. The default pipeline is unchanged: the new node is shown commented out.

Codeman now publishes a [preview](../tasks/preview.md) stage, which presents each task's finished work after review, in `docs/preview/<the plan's name>/`, and shows its media in the issue.

| | Before | Now |
| --- | --- | --- |
| Stages | Seven, `resolve-conflicts` and `merge` | Also `preview`, which a pipeline places after review |
| A stage's contract | — | `max-bytes`: the most bytes one run commits, all files together |
| Placeholders | — | `{{preview-path}}`, the task's preview folder |
| The preview's run comment | Links and images as text | Its links to files of its task's folder, pinned to a commit; images inline |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Rename a stage of your own called `preview`**, if you have one: its node's `stage` and its file, `.codeman/stages/preview.md`. Otherwise the file narrows Codeman's preview, whose label, folder and size limit it cannot change, and `select` may refuse it.
3. **To use it**, uncomment the template's `preview` node, after review ([add it to the pipeline](../tasks/preview.md#add-it-to-the-pipeline)).
4. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and logs that the preview stage's instructions are Codeman's built-in `stages/preview.md`.

To roll back, between runs: remove the preview node and pin the older commit again. A task left with `codeman:preview` goes back to a state of Codeman's by hand, and the folders under `docs/preview/` stay.

### The docs stage

- **Since:** 2026-12-07, from `80e0972` ([plan to add a docs stage](../plans/2026-12-07-add-a-docs-stage.md)).
- **Who is affected:** every installation, which may now use it; above all a pipeline with a stage of its own called `docs`.
- **Breaking:** no. The templates stay version 7. The default pipeline is unchanged: the new node is shown commented out.

Codeman now publishes a [docs](../tasks/docs-stage.md) stage, which checks the documentation each task changes or affects before review, and fixes it. It changes documentation only.

| | Before | Now |
| --- | --- | --- |
| Stages | Seven, `resolve-conflicts`, `merge` and `preview` | Also `docs`, which a pipeline places before review |
| A node called `docs` | A stage of the repository's own, anywhere | Codeman's docs stage, before review only, and never a team's member |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Rename a stage of your own called `docs`**, if you have one: its node's `stage`, its file, `.codeman/stages/docs.md`, and the teams and profiles that name it. Otherwise the file narrows Codeman's docs stage, whose label and paths it cannot widen, and `select` may refuse it.
3. **To use it**, uncomment the template's `docs` node, and make review need it ([add it to the pipeline](../tasks/docs-stage.md#add-it-to-the-pipeline)).
4. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and logs that the docs stage's instructions are Codeman's built-in `stages/docs.md`.

To roll back, between runs: remove the docs node, make review need test again, and pin the older commit. A task left with `codeman:docs` goes back to a state of Codeman's by hand.

### Profiles by team size

- **Since:** 2026-12-07, from `97c3207` ([plan for profiles by team size](../plans/2026-12-07-profiles-by-team-size.md)).
- **Who is affected:** every installation, which may now use it; above all an organization whose `CODEMAN_SETTINGS` serve repositories on several commits.
- **Breaking:** no. The templates stay version 7, and settings without the new conditions choose the same profiles as before.

A profile's `min-stages` and `max-stages` test how many stages a node runs at once: 1 for a single stage, and for a team its members in the round plus the merge agent ([by team size](../settings/profiles.md#by-team-size)).

| | Before | Now |
| --- | --- | --- |
| A team's agents | Each served by its stage's profile alone | Also by the team's count, through `min-stages` and `max-stages` |
| `min-stages` or `max-stages` in a profile | Stops the run: "unknown setting" | A condition |
| A team's agent that no settings serve | The leg stops before the team, and the next run tries again | The task is blocked, and its panel names the agent and the count |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Before shared settings use the conditions**, pin it in every repository that reads them: an older commit stops the run on `min-stages` or `max-stages`.
3. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and warns of no team size that the settings leave unserved.

To roll back: remove `min-stages` and `max-stages` from the settings, then pin the older commit.

### Generators and media stages

- **Since:** 2026-12-08, from `58dff0c` and after ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)).
- **Who is affected:** every installation, which may now use them; above all a pipeline with a stage of its own called `image`, `video`, `audio` or `model-3d`, and an organization whose `CODEMAN_SETTINGS` serve repositories on several commits.
- **Breaking:** no. The templates stay version 7, no secret or variable is new, and settings without generators run as before.

A profile may now name a [generator](../glossary.md#generator): its stages' agent gets a [tool](../tasks/generator-tools.md) that makes images, videos, speech, music or 3D meshes ([groups](../settings/profiles.md#groups)).

| | Before | Now |
| --- | --- | --- |
| Profiles | A language model each | Also generators, by [kind](../glossary.md#kind), with the keys `group` and `kind` |
| Stages | Seven, `resolve-conflicts`, `merge`, `preview` and `docs` | Also the [media stages](../tasks/media-stages.md), `image`, `video`, `audio` and `model-3d`, which a pipeline places before review |
| A stage's contract | `max-bytes` | Also `max-file-bytes`, up to 64 MiB, in place of the setting |
| The issue's links to media | The file's size | Its kind too, for a video, an audio file or a 3D model: `(video, 3.1 MB)` |
| Pods | One model | A [group's pod](../inference/pods.md#a-groups-pod) also serves its generators; a [tool's pod](../inference/pods.md#a-tools-pod) serves a generator outside the agent's instance. The pod's document gains `manifest`, and its `resolution` gains `generators` |
| The ledger | One run per agent | Also a run per tool's pod, with `agentRun` and `tools` |
| Between jobs | — | `tool-runs` and `encrypted-tool-keys` from `open-key`, `kept-tool-pods` from `close-key`. Codeman's `stage.yml` passes them; a tool's pod's token travels encrypted with `CODEMAN_KEY_ENCRYPTION_SECRET` |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Before shared settings use `group` or `kind`**, pin it in every repository that reads them: an older commit stops the run on them. The same holds for `max-file-bytes` in a stage file of the repository's own.
3. **Rename a stage of your own called `image`, `video`, `audio` or `model-3d`**, if you have one: its node's `stage`, its file in `.codeman/stages/`, and the teams and profiles that name it. Otherwise the file narrows Codeman's media stage, and `select` may refuse it.
4. **To use them**, add generator profiles and a media node ([add one to the pipeline](../tasks/media-stages.md#add-one-to-the-pipeline)). Before naming an OpenRouter generator, read its terms ([OpenRouter's generators](../inference/openrouter.md#generators)).
5. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes. A task that reaches a media node says, in its run comment, that its instructions are Codeman's built-in `stages/<stage>.md`.

To roll back, between runs: remove the generator profiles, `group`, `kind` and the media nodes, then pin the older commit. A tool's pod ends with its runs, as any pod. A task left with a media stage's label goes back to a state of Codeman's by hand.

> [!NOTE]
> For Codeman's contributors: the e2e suite gains the `generators` profile, a group of the workflow's matrix that needs a linux/amd64 host ([the suite](../development/e2e/suite.md)). The dispatch-only [OpenRouter check](../development/e2e/openrouter-check.md) reads the secret `CODEMAN_OPENROUTER_API_KEY` from Codeman's `E2E` environment: a regular OpenRouter API key, used only by Codeman's code outside the jail.

### Pods stop sooner once nobody uses them

- **Since:** 2026-12-21, `5e3f280` ([plan to stop pods nobody uses sooner](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)).
- **Who is affected:** pod profiles and tools' pods.
- **Breaking:** no. The templates stay version 7; no setting, secret or variable changes.

The agent job now signs the life of each of its pod runs, so a pod's gateway stops a run, then the pod, minutes after its job is gone ([signs of life](../inference/pods.md#signs-of-life)).

| | Before | Now |
| --- | --- | --- |
| A run whose `agent` job died, as after a forced cancel | Stopped after 30 minutes without a request | Stopped 5 minutes after its last sign of life; one whose job never signed, after 30 minutes without a request, as before |
| An agent that sends no request for 30 minutes, as while it runs a long test | Stopped | Goes on while its job signs |
| A pod whose runs were all stopped that way | Waited 15 minutes for their `close-key` | Waits 5 minutes, unless a task keeps it |
| A pod kept for the task's next run, whose node runs on other keys only, as on OpenRouter | Kept until that run, then released | Released at once: handed over to the pool's ready tasks, or terminated ([keeping](../inference/pods.md#keeping)) |
| A pod handed over while the task's leg goes on in this run | Not handed over: kept for the leg | Handed over, and `next-run` starts the run that forms the takers' batch |
| A keep lease in the pod registry | `until` | Also `from`, its start, and `open-key` logs how long the pod waited since then ([data layout](../backend/data-layout.md)) |

A pod runs the gateway of the commit that created it, and pods with different gateways never share ([claiming](../inference/pods.md#claiming)). So pods that run when you pin the new commit keep the 30 minutes until they end. A gateway from before ignores `alive`; older versions ignore a lease's `from`.

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both, between runs.
2. **Let the agent job reach its pods** for its whole length, setup and hooks included, as it already does for its watch.

#### How to verify

A task that rejoins its kept pod logs, in `open-key`, `Pod … waited … minutes for this run since the task's run that kept it closed.`

### Media stages in teams, and the assets stage

- **Since:** 2026-12-23, from `9d588ba` and after ([plan for media stages in teams and an assets stage](../plans/2026-12-23-media-stages-in-teams-and-an-assets-stage.md)).
- **Who is affected:** every installation; above all a pipeline with a media node, a repository with a file of a media stage that writes `routed: false` or with a stage of its own called `assets`, and an organization whose `CODEMAN_SETTINGS` serve repositories on several commits.
- **Breaking:** yes, for a media node after review, a media stage's file with `routed: false`, and some stages of the repository's own called `assets`: `select` refuses the pipeline. The templates stay version 7.

Teams may now hold the media stages, `docs`, a new [`assets`](../tasks/assets-stage.md) stage and the repository's own stages. The media stages are routed, and run without their tools.

| | Before | Now |
| --- | --- | --- |
| A team's members | `web`, `design`, `code`, `test` and the repository's own stages | Every stage that commits its work, but `plan`, `route`, `review`, `merge`, `resolve-conflicts` and `preview` ([members](../tasks/teams.md#members)) |
| A dynamic team's possible members | `web`, `design`, `code`, `test` | Also `image`, `video`, `audio`, `model-3d` and `assets` ([dynamic teams](../tasks/teams.md#dynamic-teams)) |
| A media node | Not routed: it worked on every leg that reached it, before or after review | Routed: after a route, it works only when the route chooses it. After review, refused |
| `routed` in a media stage's file | `false`, or left out | `true`, or left out: `false` is refused |
| A media stage without its tools | Its run ended before its agent started; `open-key` failed when its tools' pod could not open | Its agent runs and makes its files by other means, with a warning in the log and the run comment ([without its tools](../tasks/media-stages.md#without-its-tools)) |
| Stages | Seven, `resolve-conflicts`, `merge`, `preview`, `docs` and the media stages | Also `assets`, routed, which a pipeline or a dynamic team places before review |
| A file `.codeman/stages/assets.md` | A stage of the repository's own | A file of Codeman's `assets`, which narrows its contract and cannot change its label nor `routed` |
| The route's fixed order, for a task just planned | From design, in the pipeline's order | The same; in a dynamic team, the media stages and `assets` too. Since [a failed route blocks the task](#a-failed-route-blocks-the-task), no fixed order runs: the task blocks |
| `min-stages`, `max-stages` | A whole number from 1 to 10 | A whole number from 1 |
| A profile that names a team's member, or `merge` | `select` warned that it is no node of the pipeline | No warning |
| The run comment's links | The preview's and a media node's files | Also an `assets` run's, and a media or `assets` member's in its team section. SVGs, fonts and more video, audio and 3D formats are links with their kind |
| The template's pipeline | plan, route, web, design, code, test and review; the rest commented out | plan, route, merge-check, resolve-conflicts, a dynamic team, docs, review and preview; a single `code` node commented out ([the default pipeline](../tasks/pipeline.md#the-default-pipeline)) |
| A group's pod's generators | Downloaded and installed at the pod's start | Each once a run that may use it opens, in the background; a job waits for its own ([the third stage](../inference/pods.md#the-third-stage)) |
| `POST /admin/run` | — | `generatorKinds`, optional: the kinds the run's tools may use on the pod |

A pod runs the gateway of the commit that created it. So pods that run when you pin the new commit download every generator at their start until they end: a gateway from before ignores `generatorKinds`. A newer gateway that gets none, as from an older `open-key`, prepares a generator at its first job.

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Move a media node that comes after review** before it, and make review need the node before it: `select` refuses a routed node after review.
3. **Remove `routed: false`** from `.codeman/stages/image.md`, `video.md`, `audio.md` and `model-3d.md`, if they have it.
4. **Rename a stage of your own called `assets`**, if you have one: its node's `stage`, its file, `.codeman/stages/assets.md`, and the teams and profiles that name it. Otherwise the file narrows Codeman's `assets`, and `select` may refuse it.
5. **Check your media nodes after a route.** The route now chooses them, from their `description`. A task whose route ran before the upgrade did not choose them: they stay idle until its next route. To steer the route, write a `description` in the stage's file ([the contract](../tasks/stage-instructions.md#the-contract)).
6. **Before shared settings use `min-stages` or `max-stages` above 10**, pin the new commit in every repository that reads them: an older commit stops the run on them.
7. **To use the new default pipeline**, copy `codeman-task.yml` again from the new commit, and keep your own jobs. Its `merge-check` asks for `checks: read` and `statuses: read`: `codeman.yml` must grant them, as its template does since [checks and hooks](#checks-and-hooks). Size the pod of the team's profiles for its agents ([calibrating a pod for a team](../tasks/teams.md#calibrating-a-pod-for-a-team)).
8. **Check it.** Run Codeman by hand: `Codeman / Select tasks` passes, and warns of no team size that the settings leave unserved. A dynamic team may now run up to ten agents at once.

To roll back, between runs: remove `assets`, the media members and the teams' new members, bring `min-stages` and `max-stages` back to 10 at most, then pin the older commit. A task left with `codeman:assets` goes back to a state of Codeman's by hand.

### A failed route blocks the task

- **Since:** 2026-12-23, `be0c514` ([plan for a failed route that blocks the task](../plans/2026-12-23-a-failed-route-blocks-the-task.md)).
- **Who is affected:** every installation; tasks whose routing agent fails, runs out of time, or writes no output or an invalid one.
- **Breaking:** no. Nothing changes in settings or workflow files, and the templates stay version 7.

| | Before | Now |
| --- | --- | --- |
| A route whose result cannot be used | The routed nodes ran in a fixed order: from design for a task just planned, from code for a request or a review; in a dynamic team, every possible member | The task goes to `codeman:blocked`, and no routed node of the run works ([when its result cannot be used](../tasks/stages.md#when-its-result-cannot-be-used)) |
| Its run comment | Listed the stages of the fixed order | Gives the reason, then how to try again: `/codeman continue <guidance>` or `/codeman replan <what to change>` |
| A `/codeman fix` or a review's changes it saw | Handled | Read again by the route after `/codeman continue`, and by the stages it chooses |
| A record without a route, from before routing | The fixed order | The same |

#### What to do

1. **Pin the new commit** after each `@` of Codeman's workflows, in `codeman.yml` and `codeman-task.yml`, the same in both.
2. **Go on with a blocked task** as its run comment says: `/codeman continue <guidance>` routes it again.

#### How to verify

A task whose route cannot be used ends its run in `codeman:blocked`, and the run comment says "Codeman could not use the routing agent's result, so the task is blocked".

## Older versions

What Codeman does with what older versions left: tasks, pod images and records. None asks for anything, except where a row says so.

> [!NOTE]
> Since [the task pipeline](#the-task-pipeline), Codeman reads no task record of version 2 or older: the rows below about records apply only to commits before it.

### Tasks from older versions

- **Since:** 2026-09-28 to 2026-10-02.
- **Who is affected:** tasks still open from before those commits.
- **Breaking:** no.

| Left by an older version | Since | What Codeman does now |
| --- | --- | --- |
| The label `codeman:in-progress` | `f17ed96` (2026-09-28), the stages | It is left from before the [routed stages](../glossary.md#routed-stage): the task goes on in the code stage |
| A [task record](../glossary.md#task-record) that is not compressed | `50f62b7` (2026-10-01) | Records written before compression are still read |
| A task without a decisions comment | `6658cb9` (2026-10-01) | Tasks from before this comment existed get it in their next run |
| A record without a route | `cac11b5` (2026-10-02), routing | Tasks from before routing go on in the fixed order |
| A route without review | `1ff96ea` (2026-10-02), review always runs | Records from before review always ran may hold a route without it, which still ends with review |
| An empty route | `1ff96ea` (2026-10-02) | From when the router could block the task: `/codeman continue <guidance>` routes it again |
| A record without the staged workflows' blobs | 2026-10-23, [accept only the listed workflows](../plans/2026-10-23-accept-only-the-listed-workflows.md) | The first `/codeman accept-workflows` moves nothing and lists them; the next one moves them if unchanged since ([accepting](../runs/changes.md#accepting)) |

#### What to do

Nothing, except `/codeman continue <guidance>` for a task with an empty route ([routing](../tasks/stages.md#routing)), and a second `/codeman accept-workflows` for a task whose record has no staged workflows' blobs.

#### How to verify

The task's [status comment](../glossary.md#status-comment) shows the stage it goes on with.

### Older pod images

- **Since:** 2026-10-05 to 2026-10-14: the images pinned from `63d74fe` to `df7b528`.
- **Who is affected:** a version of Codeman before `df7b528`, a `pod-image` input that names an older image, and pods that still run one.
- **Breaking:** no.

Versions before `df7b528` pin `ghcr.io/codenergy-dev/codeman-pod`, the images published before the image per engine ([dependencies](../development/dependencies.md#codemans-pod-images)).

| Image | Pinned | What Codeman does |
| --- | --- | --- |
| `codeman-pod@sha256:6a7617fc…`, before shared pods | `63d74fe` to `4ef93ac` (2026-10-05 to 2026-10-08) | It serves one run at a time. Codeman lists it in `SINGLE_RUN_IMAGES` ([`ollama.ts`](../../src/inference/ollama.ts)), and its pods' settings include the task. So each task has a pod of its own, which it keeps for its next run |
| `codeman-pod@sha256:3252d417…`, before Ollama settings | `4ef93ac` to `df7b528` (2026-10-08 to 2026-10-14) | It cannot apply Ollama settings, nor can the image before it: both are in `IMAGES_WITHOUT_OLLAMA_SETTINGS`. A run with Ollama settings stops on them before any pod is created. Runs without get neither the derived `num-parallel` nor the computed context, nor the check of the GPU, and keep their pod settings ([Ollama's pod images](../settings/ollama.md#pod-images)) |
| Any other image, from a `pod-image` input | — | It must serve several runs. A pod whose gateway reports an older `version` fails the run, and the error says to list its image |

- **The gateway's version.** The gateway reports its API `version` with its state: 2 serves several runs, and an older gateway reports none ([the gateway](../inference/self-hosted.md#the-gateway)). The error says: `Pod <ID>'s gateway serves one run at a time: list its image in SINGLE_RUN_IMAGES (src/inference/ollama.ts) to give each task a pod of its own on it.`
- **Sharing and splitting.** Tasks share a pod and split its cost by the second only on an image that serves several runs.
- **Capacity.** A pod's [capacity](../glossary.md#capacity) is its `OLLAMA_NUM_PARALLEL` or its `max-num-seqs`. A pod that gets neither, on an older image, has no limit.
- **Codeman's images per engine.** `codeman-ollama` and `codeman-vllm` are no longer built, and stay on GHCR ([dependencies](../development/dependencies.md#codemans-pod-images)). Versions that pin them keep running them.
- **Runs that name no task.** A run that names no task replaces every run on the gateway. Serverless runs start that way, and so did Codeman before shared pods (`154c895`, 2026-10-06).

Which images stay listed, and why, is in [pod images](../development/guide.md#pod-images).

#### What to do

Nothing. To get shared pods, Ollama settings and the fit, run a version at or after `df7b528`.

#### How to verify

[`src/inference/images.ts`](../../src/inference/images.ts) at your commit names `codeman-ollama` and `codeman-vllm` in `POD_IMAGES`, or the official images in `ENGINE_RELEASES`.

### Older ledger records

- **Since:** 2026-10-06 to 2026-10-08, and 2026-12-05.
- **Who is affected:** tasks and [ledger runs](../glossary.md#ledger-run) recorded before those commits.
- **Breaking:** no.

| Recorded before | Since | What Codeman does now |
| --- | --- | --- |
| The ledger | `e694970` and `0bf6daa` (2026-10-07) | A task that started before the ledger carries what its record counted then: `carried`, on its first run in the ledger ([budget](../budget/budget.md)). `select` passes the record's total to the [key jobs](../glossary.md#key-jobs) for it |
| Providers, in the ledger | `27f0ece` (2026-10-08) | Runs picked before providers have the account, `openrouter` or `runpod`, and a `mode`: `openrouter`, `pod` or `serverless`, in place of `provider` ([data layout](../backend/data-layout.md#ledger-runs)) |
| Providers, in the spend table | `27f0ece` (2026-10-08) | Rows recorded before providers keep the name they had ([spend](../budget/spend.md)) |
| The spend table kept the provider | `4cdc3cf` (2026-10-06) | Rows recorded before the record kept it show "—" |
| A pod's cost by its requests | `fe146ac` (2026-12-05) | Pod runs closed before have no `processingCost`, `idleCost` or `startCost`, and their spend rows no pod time: they count their `cost` as before, and the note leaves them out ([spend](../budget/spend.md#where-a-pods-time-went)) |

The organization's older `pods`, `contexts` and `endpoints` are in [GPU batches across repositories](#gpu-batches-across-repositories).

#### What to do

Nothing.

#### How to verify

The task's spend table shows its older runs, with the name they had or "—".
