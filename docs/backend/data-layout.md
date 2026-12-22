# Data layout

This page lists the documents Codeman keeps in its [backend](../glossary.md#backend): where each lives, which job writes and reads it, and its fields ([`src/store/layout.ts`](../../src/store/layout.ts)).

- What belongs to an organization, the repositories' owner, is under it: its runs and events, which the budgets read. A user account is its own organization.
- What a [pool](../glossary.md#pool-of-organizations) shares is under the pool, named by its ID ([pools](../runs/batches.md#pools)): the pod registry, the Serverless endpoints' runs, the board and the batches.
- The [cache of fits](../glossary.md#cache-of-fits) and the release checks depend on no organization.
- One project can serve several organizations and pools.
- Owners, repositories and pools are lowercase, as GitHub compares them.

The [task record](../glossary.md#task-record) is not in the backend: it lives in the status comment on GitHub ([comments](../tasks/comments.md#the-task-record)).

## Overview

```text
organizations/{owner}                        the organization's pool declaration
├── runs/{run}                               ledger runs
├── events/{run}-{type}[-{subject}]          what the jobs did
├── claims/{owner%2Fname#number}             the tasks runs work on
└── pods/, contexts/, endpoints/             from before pools: history
pools/{pool}
├── pods/{nonce}                             the pod registry
├── board/{owner%2Fname}                     each repository's ready tasks
├── batches/{run}-{attempt}-{n}              batches on one pod
└── endpoints/{endpoint}/runs/{run}-{reservation}
                                             Serverless runs' billed times
contexts/{key}                               the cache of fits
releaseChecks/{key}                          release checks that passed
```

## Collections

| Path | Written by | Read by | Lifetime |
| --- | --- | --- | --- |
| `organizations/{owner}` | `select`, which declares the organization's pool | The `select` of every member of the pool | Rewritten by each `select` |
| `organizations/{owner}/runs/{run}` | `select`, `open-key`, `close-key` | `open-key` (the reservation), `close-key` (the task's total, the split), and the job that records a pod's untracked time | Kept |
| `organizations/{owner}/events/…` | `select` and the [key jobs](../glossary.md#key-jobs) | No job: they are an audit | Kept |
| `organizations/{owner}/claims/{owner%2Fname#number}` | `select`, in its transaction with the board and batches; each node's `start` and `release-pod`, which mark its leg; the `release-pod` or `start` that ends the leg, or `settle`, which delete their own run's | The repository's `select`s, and each node's `start` | Deleted at the end of the run's leg, by the `select` that fails after writing it, or by the next `select` once expired |
| `organizations/{owner}/pods`, `contexts`, `endpoints` | No job any more | The budgets, for the older pods' untracked time | History from before pools ([upgrading](../installation/upgrading.md#gpu-batches-across-repositories)) |
| `pools/{pool}/pods/{nonce}` | `open-key` (claim, register, sweep), `close-key` and `release-pod` (leave, hand over), and the job that terminates the pod (untracked time) | `open-key`; `select` and `release-pod`, for the free seats; the budgets, for untracked time | Kept, `live: false` once ended |
| `pools/{pool}/board/{owner%2Fname}` | `select`, which rewrites its repository's snapshot whole | The pool's `select`s | Read until `expiresAt`, 25 hours later |
| `pools/{pool}/batches/{run}-{attempt}-{n}` | `select` | `select`; `open-key`, for a pod's room | Read until `expiresAt`, 30 minutes after it forms; kept as history |
| `pools/{pool}/endpoints/{endpoint}/runs/…` | `close-key` | `close-key`, for the split | Kept |
| `contexts/{key}` | The `open-key` that created a pod, once the pod serves with a context it searched for | The `open-key` that creates a pod | Replaced on each search |
| `releaseChecks/{key}` | `open-key`, when the release policy passes a pod's releases against OSV.dev | `open-key`, when OSV.dev does not answer | Replaced on each passing check; read only for 24 hours after it |

## Fields

### Organization

`organizations/{owner}`: one document per organization ([the handshake](../runs/batches.md#pools)).

| Field | Value |
| --- | --- |
| `pool` | The ID of the pool it declares |
| `members` | The pool's organizations |
| `declaredAt` | When `select` wrote it |

### Ledger runs

`organizations/{owner}/runs/{run}`: one [ledger run](../glossary.md#ledger-run) per agent run. Each phase adds its fields; the states are in [budget](../budget/budget.md#a-ledger-runs-states).

| Phase | Fields |
| --- | --- |
| Picked, by `select` | `repository` (`owner/name`), `task`, `workflowRun`, `attempt`, `month` (`2026-10`), `status: picked`, `pickedAt`, `stage`, `model`, `provider` (`openrouter`, `runpod-pod`, `runpod-serverless` or `salad-pod`), `profile`; `batch`, the [batch](../glossary.md#batch) of a pod's run; `key`, its batch key, whose open runs a [concurrency](../settings/profiles.md#concurrency) caps |
| Picked for a [tool's pod](../budget/budget.md#tools-pods), by `open-key` | As `select`'s, with `stage` empty, and `agentRun`, the agent's run, and `tools`, the tool profiles the pod serves |
| Reserved, by `open-key` | `status: open`, `reservedAt`, `expiresAt`, `limit`; `carried`, on the task's first run in the ledger |
| Opened | `openedAt` |
| Refused | `status: refused`, `refusedAt`, `refusal` (the `open-key` status), `reason` |
| Failed | `status: failed`, `failedAt`, `reason`, and a `cost` of 0 |
| Closed, by `close-key` | `status: closed`, `closedAt`, `cost`, and when known `inputTokens`, `outputTokens`, `requests`, `maxInputTokens`, `tokensPerSecond`, `pod` and `podCost`, `endpoint` (Serverless); for a pod run whose gateway reported them, `processingCost`, `idleCost` and `startCost`, which add up to `cost` ([where a pod's time went](../budget/spend.md#where-a-pods-time-went)). Runs closed before them have none |
| Reopened | `spentBefore`, when `open-key` ran again after the run closed |
| Refreshed | A new `cost` or `podCost`; `status: expired` |

Only a refresh of an OpenRouter run's cost from its key writes `expired`. Other runs whose reservation expired stay `open`, and the budgets tell from `expiresAt`.

### Events

`organizations/{owner}/events/{run}-{type}[-{subject}]`: one document per thing a job did. Every event has `type`, `repository`, `task`, `run`, `workflowRun`, `attempt` (the job's), `job` and `at`, plus its type's own fields:

| Type | Own fields | Written by |
| --- | --- | --- |
| `task-picked` | `action`, `stage` | `select`, for every task it picks, also those without an agent |
| `key-opened` | `limit` | `open-key` |
| `key-refused` | `status`, `reason` | `open-key` |
| `key-failed` | `reason` | `open-key` |
| `pod-created`, `pod-joined`, `pod-terminated` | `pod`, also the subject; `reason` for a termination | The key jobs |
| `run-stopped` | `result`: the agent job's, when it did not succeed | `close-key` |
| `run-closed` | `cost` | `close-key` |

### Claims

`organizations/{owner}/claims/{owner%2Fname#number}`: one document per task that a workflow run works on, from its `select` to the end of its leg ([claims](../runs/runs-and-jobs.md#claims)). `select` reads them by `repository`, an equality that Firestore's automatic indexes serve, and leaves the expired ones out.

| Field | Value |
| --- | --- |
| `repository`, `number` | The task: `owner/name`, lowercase, and its issue |
| `workflowRun`, `attempt` | The run that holds it, and the attempt that picked the task. A later attempt of the same run takes it over |
| `claimedAt` | When `select` wrote it |
| `expiresAt` | The claim time plus the task's agent job minutes plus an hour; each later node that works pushes it to its own start plus the longest agent job and an hour |
| `wanted` | `true` once another run's `select` skipped the task while it had new commands: the holder's jobs then start the next run |
| `leg` | Text, JSON: the run's leg through the task's pipeline. `next`, the node due next; `first`, the node `select` admitted, empty after `settle`; `settle`, whether `settle` works on the task first; `nodes`, what each node of the run decided: `working`, `idle` or `finished`. Absent for a task only `settle` works on |

### Pod registry

`pools/{pool}/pods/{nonce}`: one document per pod Codeman created, named by the nonce of its admin token ([pods](../inference/pods.md#the-registry)). The task that takes the creation lease writes it before the pod exists.

| Field | Value |
| --- | --- |
| `settings` | The hash of the [pod settings](../glossary.md#pod-settings) |
| `model`, `gpuType`, `image`, `reuse` | What it serves |
| `provider` | `runpod` or `salad`: the cloud that runs and bills the pod |
| `account` | The GPU account's fingerprint |
| `organization` | Its creator's |
| `capacity` | The runs it serves at once, when limited |
| `batch` | Its creator's batch |
| `key` | Its creator's batch key, whose live pods a [concurrency](../settings/profiles.md#concurrency) caps; absent from older pods, which count for none |
| `status` | `creating`, `serving`, `abandoned` or `ended` |
| `live` | Whether the registry holds it: until it ends |
| `claimedAt`, `claimedBy`, `creatingUntil` | The creation lease |
| `leases` | Each with `holder` (`owner/name#task`, or `pool` for a [pool keep lease](../inference/pods.md#leases)), `run`, `kind` (`run` or `keep`) and `until`; a keep lease also `from`, when it began, absent from older documents |
| `seats` | The holders, by [seat](../glossary.md#seat) |
| `manifest` | A pod with [generators](../glossary.md#generator), a [group's](../inference/pods.md#a-groups-pod) or a [tool's](../inference/pods.md#a-tools-pod): `generators`, each with `kind` and `model`, and `swaps`, whether they swap with its model, or among themselves on a pod of generators only. Absent from a pod without generators. No job reads it back |
| `resolution` | What the pod runs and the release policy's check of it, written with the creation lease; see [below](#resolution). Absent from older pods |
| `pod`, `createdAt`, `pricePerSecond` | Once the pod exists |
| `endedAt`, `reason` | Once it ends. For a failed start, `its start failed: ` and the gateway's reason, which the tasks that joined the pod fail with. For a provider without room, `unavailable: ` and why: `select` creates no pod of its `key` for 15 minutes after `endedAt` ([no room](../inference/pods.md#no-room)) |
| `terminatedAt`, `month`, `lifeCost`, `counted`, `untracked`, `untrackedBy` | When a job terminated it: its [untracked time](../glossary.md#untracked-time), and each organization's share of it |

#### Resolution

The `resolution` of a pod's document records, for audits, what its [bootstrap](../glossary.md#bootstrap) downloads and what the [release policy](../security/release-policy.md) found when the pod's creator checked it ([`src/inference/resolution.ts`](../../src/inference/resolution.ts)). No job reads it back.

| Field | Value |
| --- | --- |
| `verdict` | `pass` or `warn`: a blocked run creates no pod |
| `source`, `cachedFrom` | `live`, or `cache` when OSV.dev did not answer and the check of `cachedFrom` stood in |
| `checkedAt` | When the policy ran |
| `image` | `reference` (the image by digest), `digest`, and `checked`: false for an image the `pod-image` input chose, which has nothing more |
| `node` | `url` and `sha256` of Node.js's tarball |
| `image`, `node` when checked | `name`, `version`, `publishedAt`, `ageDays`, `verdict`; `advisories`, each with `id`, `aliases`, `summary`, `severity`, `severityFrom`, `fixed` and, when an exception accepted it, `acceptedBecause`; `exceptions` used, each with `id` and `reason`; `bypass`, when the security fix bypass admitted a young release; `provenance` |
| `gateway` | `url` (raw.githubusercontent.com at the action's commit), `sha256`, `commit` |
| `generators` | A pod with generators only: `manifest` (`url` and `sha256`), the `models` it downloads, their `families`, and how many `releases` the policy checked |
| `reasons` | The policy's reasons, each with `level` (`warning` or `note`) and `text` |

### Board

`pools/{pool}/board/{owner%2Fname}`: one snapshot of ready tasks per repository ([the board](../runs/batches.md#the-board)).

| Field | Value |
| --- | --- |
| `repository` | `owner/name` |
| `branch` | The default branch |
| `workflow` | Its Codeman workflow's file |
| `updatedAt`, `expiresAt` | When it was written, and until when it is read |
| `tasks` | Each with `number`, `stage`, `updatedAt` (the issue's), `since`, and `offers`: JSON text of each count's `tasks`, `profile` and `key` |

### Batches

`pools/{pool}/batches/{run}-{attempt}-{n}`: one batch of tasks on one pod, named by the workflow run that formed it ([forming batches](../runs/batches.md#forming-batches)).

| Field | Value |
| --- | --- |
| `key`, `profile`, `size` | What the batch serves, and its count |
| `formedBy` | `repository`, `workflowRun`, `attempt` |
| `formedAt`, `expiresAt` | When it formed, and until when it is read |
| `members` | Each with `repository`, `number`, and `status`: `reserved`, `started` or `dropped` |

### Cache of fits

`contexts/{key}`: one combination of a pod's image, model, GPU type and engine settings, by their hash (`fitKey` in [`src/inference/selfhosted.ts`](../../src/inference/selfhosted.ts)). It holds the context that fitted it, and no secret ([Ollama's memory](../settings/ollama.md#memory)). A record without `modelContextLength` counts as bounded by the GPU's memory ([the margin](../settings/pod-engines.md#the-margin)).

| Field | Ollama | vLLM |
| --- | --- | --- |
| `image`, `model`, `gpuType`, `contextLength`, `pod` (the pod that searched), `recordedAt` | Yes | Yes |
| `modelContextLength` | The model's own context, from Ollama | The model's own context, from vLLM's auto-fit; a search that started from the cache keeps the record's |
| `digest` | The model's, from Ollama | No |
| `ollama` | The variables, without `OLLAMA_CONTEXT_LENGTH` | No |
| `parallel` | The requests Ollama serves at once | No |
| `engine` | No | `vllm` |
| `vllm` | No | Its settings, without `max-model-len` |
| `concurrency`, `cacheTokens` | No | The requests of the context, and the tokens its K/V cache holds ([vLLM's memory](../settings/vllm.md#memory)) |
| `loads` | Ollama's loads | vLLM's starts |

### Release checks

`releaseChecks/{key}`: one release check that passed, for one set of pinned releases and exceptions, by their hash with the policy's version (`releaseCheckKey` in [`src/inference/release-policy.ts`](../../src/inference/release-policy.ts)). When OSV.dev does not answer, a check of the last 24 hours stands, with a warning; an older one does not, and the run stops ([when OSV.dev does not answer](../security/release-policy.md#when-osvdev-does-not-answer)). It holds no secret.

| Field | Value |
| --- | --- |
| `releases` | The releases checked, such as `ollama 0.40.10` and `node 24.22.1` |
| `verdict` | `pass` or `warn` |
| `checkedAt` | When it was checked against OSV.dev |
| `result` | The whole check, as JSON text, as the policy reads it back |

### Serverless endpoint runs

`pools/{pool}/endpoints/{endpoint}/runs/{run}-{reservation}`: one Serverless run's time on the endpoint's worker, by the run and its reservation's time in milliseconds ([splitting](../inference/serverless.md#splitting-shared-worker-time)).

| Field | Value |
| --- | --- |
| `run`, `repository`, `task`, `reservedAt` | The run |
| `from`, `to` | The bounds of its billed times |
| `pricePerSecond` | The worker's price |
| `busy` | Its billed times, as JSON text of `[from, to]` pairs in milliseconds |
| `estimate` | Its gateway's estimate |
| `share`, `splitAt` | The last split's share, and when it ran |

## IDs

- A run's ID is `{workflow run}-{attempt}-{task}`: the [workflow run](../glossary.md#workflow-run), the attempt in which `select` picked the task, and the task.
- A [team's](../tasks/teams.md) agent after the first has its stage before the task: `{workflow run}-{attempt}-{stage}-{task}`. A [tool's pod's](../budget/budget.md#tools-pods) run has `tool.<n>` there, after the agent's: `123-1-tool.1-7`.
- Workflow runs' IDs grow with time, so runs sort in the order they started.
- `select` gives the ID to the task's jobs, in its `ledger-run` output.
- A re-run of failed jobs keeps the attempt that picked the task, and so writes the same run. A re-run of the whole workflow picks again, as a new run.

## Queries and indexes

Firestore's automatic single-field indexes serve every query:

- The budgets' queries filter on equality only: an organization's or a repository's runs of a month, a task's runs, a pod's runs, and the pods that ended in a month.
- So does the count of a batch key's open runs, by `key` and `status`.
- So do the registry's: the pool's live pods, of some settings, of a batch key, or all.
- The split's query, an endpoint's runs whose times end after a moment, is a range on one field.
