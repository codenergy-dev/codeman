# Glossary

The terms the docs use, one meaning each. A term with several meanings points to its qualified forms; use those.

## A

### Account

Always qualified: the OpenRouter account, whose credits the task keys spend; the [GPU account](#gpu-account), on Runpod or Salad; or the backend's [service account](#service-account), in Google Cloud. The [operator](#operator) has a service account of its own there, always called the operator's. A GitHub user account counts as its own organization.

### Account fingerprint

How Codeman names a [GPU account](#gpu-account) without its key: the first 16 hex characters of an HMAC-SHA256 of a fixed label with the account's key: the [Runpod API key](#runpod-api-key), or the [Salad API key](#salad-api-key), whose label also names the Salad organization and project. A pod's registry document and environment carry it, so a task joins only pods of its own account. See [pods](inference/pods.md).

### Action

What `select` makes a workflow run do for a task: `plan`, `route`, `implement` (a routed stage), `record` (apply the maintainers' answers) or `accept` (move the accepted workflows). It is `none` when nothing can move. It is not a GitHub Action. See [jobs](runs/runs-and-jobs.md#jobs).

### Admin token

The token that manages a pod's gateway, on `/usage` and the `/admin/` routes: an HMAC of the [GPU account's](#gpu-account) key and the pod's nonce. Only the [key jobs](#key-jobs) can derive it; the pod keeps only its hash. See [the admin token](inference/self-hosted.md#the-admin-token).

### Admission

What serves a node's agent run: the first node of a [leg](#leg) is admitted by `select` with its [batches](#batch); a later node, by its own `start`, with the same rules, alone. A node no seat admits stops the leg. See [admission](tasks/pipeline.md#admission).

### Agent run

One stage of one task: one agent, run by the harness in the task's `agent` job, with its own task key or run token. See [stages](tasks/stages.md).

### App token

A token of the [GitHub App](#github-app)'s installation, which a job requests with the App's private key, with only the permissions it needs. The token action revokes it when the job ends. See [secrets](security/secrets.md#github-app-private-key).

### Assets stage

The stage Codeman publishes to make media of any kind, `assets`: with the generator tools of every kind that profiles serve it, or by other means, such as SVG or scripts. It changes media files only, is routed, and may be a [team's](#team) member. See [the assets stage](tasks/assets-stage.md).

### Attribute condition

The expression on the Workload Identity provider that decides which GitHub OIDC tokens reach the backend: those of the organization's repositories, or of listed ones, from `codeman.yml` on the default branch, and from a job of Codeman's own workflows. It is not a profile condition. See [installation](installation/setup.md#4-set-up-the-backend).

## B

### Backend

The Firebase project, with Cloud Firestore, where Codeman keeps what its jobs share across runs and repositories. Tasks' state stays on GitHub. See [backend](backend/backend.md).

### Base

What a [layer](#layer) applies its values over: what the layers before it resolve to. A value the layer does not set is the base's. A profile's base is the [top level](#top-level). See [layers](settings/reference.md#layers).

### Batch

The tasks that run at once with the same resolved settings. On a pod, a batch may take tasks of the pool's other repositories; on OpenRouter and Serverless, it is the tasks of one workflow run that take the profile. See [batches across repositories](runs/batches.md).

### Board

The pool's index of ready tasks that a pod profile could serve, one snapshot per repository, from which `select` forms batches. GitHub stays the source of truth. See [the board](runs/batches.md#the-board).

### Bootstrap

The command of a pod: it downloads Node.js and the [gateway](#gateway), checks each one's SHA-256, then runs the gateway, in the engine's official image. See [starting](inference/pods.md#starting-1).

### Brief

The routing agent's instructions to one routed stage it chooses. The routing stage's run comment shows each brief. See [routing](tasks/stages.md#routing).

### Broker

The [operator's](#operator) only process that opens the [vault](#vault). It listens on a Unix socket, offers named [operations](#operation), and trusts no caller. It is not the [gateway](#gateway) of a pod. See [the broker](operator/broker.md).

## C

### Cache of fits

The contexts that fitted a pod's image, model, GPU type and engine settings before, kept in the backend. The task that creates a pod reads it, and records what the pod found after a search. See [Ollama's memory](settings/ollama.md#memory) and [vLLM's](settings/vllm.md#memory).

### Capacity

The most runs a pod serves at once: its parallel requests. A task that finds every pod of its settings full creates another, while its profile's [concurrency](settings/profiles.md#concurrency) allows. See [shared pods](inference/pods.md#shared-pods).

### Change policy

The rules by which `apply` keeps or drops each path the agent changed, stages the workflows it wrote, and commits the rest to the [task branch](#task-branch). See [change policy](runs/changes.md#change-policy).

### Change request

The name the platform interface gives a pull request, so that other platforms can map theirs. On GitHub, it is a pull request. See [platforms](development/platforms.md).

### Claim

A task that a [workflow run](#workflow-run) works on, from its `select` to the end of its [leg](#leg), in Codeman's store: no other run's `select` picks it meanwhile. It records the node due next and what each node of the run decided. It expires after the task's agent job's timeout plus an hour, which each node that works pushes on. See [claims](runs/runs-and-jobs.md#claims).

### Check node

A [node](#node) that calls Codeman's `check.yml`: a `merge`, `ci` or `run` check without an LLM, whose outputs feed the `when` of the nodes after it. It is no stage: legs pass through it. See [checks and hooks](tasks/checks-and-hooks.md#check-nodes).

### Chat

A [team's](#team) MCP server of Codeman's, outside every jail, through which its agents post and read messages. It relays them as untrusted text. See [the chat](tasks/teams.md#the-chat).

### Codeman's commit

The commit of Codeman that every job checks out and runs: a full SHA on Codeman's `main`, which the repository's workflow files pin in each `uses:` of Codeman's workflows. It is what a "version of Codeman" means. See [Codeman's commit](runs/runs-and-jobs.md#codemans-commit).

### Condition

Always qualified: an [attribute condition](#attribute-condition), on the backend's Workload Identity provider, or a [profile condition](#profile-condition), in the settings.

### Context

The tokens one request can hold. A pod serves the largest context that fits its GPU, at least 64000 tokens or the model's own when smaller, and the agent is told it. See [Ollama's memory](settings/ollama.md#memory).

### Contract

The front matter of a stage's [instructions](#stage-instructions): its label, whether it is routed, the paths it may change, the statuses it may report and its declared outputs. A file of a built-in stage may only narrow the built-in's. See [the contract](tasks/stage-instructions.md#the-contract).

### Contract tests

The tests that every [store](#store) must pass ([`src/store/contract.ts`](../src/store/contract.ts)): the store in memory always, and Firestore's emulator when it runs. See [Firestore's emulator](development/guide.md#firestores-emulator).

### Count

The size of a batch, from 1 to 10, which a profile's `tasks`, `min-tasks` and `max-tasks` conditions test. The counts also decide how many tasks a workflow run takes. See [profiles](settings/profiles.md#conditions).

## D

### Data key

The random key that encrypts the body of the [vault's](#vault) file. The file holds it encrypted, once by a key made from the password and once by one made from the [Touch ID key](#touch-id-key). See [keys](operator/vault.md#keys).

### Declared output

A typed value a stage's [contract](#contract) declares, which its agent writes in `output.json`'s `outputs`, and which its node records and gives in its `result`. See [declared outputs](tasks/stage-instructions.md#declared-outputs).

### Doctor

The [operator's](#operator) check of a whole setup, `codeman doctor`. Its checks are not the [pipeline's](tasks/checks-and-hooks.md): they run on a person's computer, and only read. See [doctor](operator/doctor.md).

## E

### Engine

What serves the model on a pod: Ollama or vLLM, chosen with `engine`. A Serverless endpoint runs Runpod's vLLM worker. See [providers](settings/providers.md#runpod-pod).

### Engine block

The `ollama` or `vllm` block of the settings, whose keys tune a pod's [engine](#engine). A layer or profile that names another provider drops it, and one that names another engine drops the other engine's block. See [the block](settings/pod-engines.md#the-block).

### Entry

The triggers that start the pipeline at a [node](#node): `new`, `replan`, `decisions`, `fix` and `changes`, each on exactly one node. See [entries](tasks/pipeline.md#entries).

### Estimate

A run's cost that Codeman computes rather than reads from a bill: a Serverless run's share of the worker's estimated time, or a pod run's time when its gateway cannot report its share. On Salad, which has no billing API, every pod run's cost is one. The organization's [month](#month) reconciles the estimates with Runpod's hourly billing, and counts Salad's as they are. See [self-hosted runs](budget/spend.md#self-hosted-runs).

Ollama's context estimate is not a cost: it is a first guess at the [fit](#fit) ([Ollama's memory](settings/ollama.md#memory)).

## F

### Fallback

The next profile that holds for a task, in the list's order, then the top level: what serves the task when the profile it prefers has every instance busy, or its provider had no room for a pod. See [fallback](settings/profiles.md#fallback).

### Federated token

The token that Google's Security Token Service gives a job in exchange for its [OIDC token](#oidc-token), through the [Workload Identity provider](#workload-identity-provider). The job exchanges it in turn for the [service account](#service-account)'s access token. See [access](backend/backend.md#access).

### Fit

The context and parallel requests at which a pod's model and its K/V cache fit wholly on the GPU. The pod's gateway finds it as the pod starts, and `open-key` logs it. See [Ollama's memory](settings/ollama.md#memory) and [vLLM's](settings/vllm.md#memory).

### Fixed order

The routed nodes of a leg in the pipeline's order, a dynamic team's members included, which a task whose record has no route, from before routing, runs. A route whose result cannot be used no longer falls back to it: the task blocks. See [when its result cannot be used](tasks/stages.md#when-its-result-cannot-be-used).

### Flex price

Runpod's price for a Serverless flex worker: a worker that scales to zero when idle. Codeman prices a Serverless run at the flex price of the endpoint's dearest GPU type, times its GPUs per worker. See [what a run costs](inference/serverless.md#what-a-run-costs).

### Floor

The least [context](#context) a pod gives an agent: 64000 tokens, or the model's own context when smaller. When the model does not fit even at the floor, the pod's start fails. See [context and the GPU](settings/pod-engines.md#context-and-the-gpu).

## G

### Gateway

Codeman's program in front of a self-hosted engine: it holds the runs' tokens and limits, records each request, and splits a pod's time. It runs in the pod, or, for Serverless, in the agent job. See [the gateway](inference/self-hosted.md#the-gateway).

### Gateway run

A run as the gateway serves it: one task's token, limit and request records. On a pod, each task has its own, named by its seat. See [the gateway](inference/self-hosted.md#the-gateway).

### Generator

A model that makes media instead of text: an image, a video, speech, music or a 3D mesh, by its [kind](#kind). A generator [profile](#profile) serves no agent: it gives the agent of its stages a generator tool, which runs the model and writes the result in the agent's work tree. See [generator tools](tasks/generator-tools.md).

### Generator server

Codeman's Python program that runs a pod's generators, one process per family of models, which the pod's [gateway](#gateway) starts and alone reaches. See [the generator server](inference/generator-server.md).

### GitHub App

The App that a maintainer registers for Codeman, under the owner that runs it. Codeman's jobs act as it, with [App tokens](#app-token), rather than with the workflow's `GITHUB_TOKEN`. Its private key is the `CODEMAN_GITHUB_APP_PRIVATE_KEY` secret. It is neither the [operator App](#operator-app) nor the [Mac app](#mac-app). See [installation](installation/setup.md#1-register-the-github-app).

### GPU account

The account that rents Codeman its GPUs: the Runpod account that the [Runpod API key](#runpod-api-key) opens, or the Salad organization and project that the [Salad API key](#salad-api-key) reaches. Pods run there, and the organization's [month](#month) reads Runpod's billing. A [pool of organizations](#pool-of-organizations) shares one. See [accounts](settings/providers.md#accounts).

### Group

Profiles that share one [instance](#instance), with the same `group` setting: one pod for a language model and its generators on `runpod-pod` and `salad-pod`, or one [task key](#task-key) per run for the agent and its tools on `openrouter`. See [groups](settings/profiles.md#groups).

## H

### Harness

The program that runs the agent in the sandbox, with the model and the task file: OpenCode today. See [the agent harness](development/dependencies.md#agent-harness-opencode).

### Hosts

The kinds of host a pod may run on, by preference, with the `hosts` setting: `secure`, data centers, the default; or `community`, machines that third parties own, which get the repository's code. Only the settings files set it. See [hosts](settings/providers.md#hosts).

## I

### Hook

A command of the repository that a stage node runs around its agent, in the agent's jail, as the agent: `before` its first session, or `after` each session, whose failures feed the fix pass. See [hooks](tasks/checks-and-hooks.md#hooks).

### Idle node

A [node](#node) that does not work in a run: it runs only its `start` job, gives `idle` as its status and its recorded result. See [several stages per run](tasks/pipeline.md#several-stages-per-run).

### Idle time

A second of a [pod](#pod) when runs are open on it and it processes no request, as while the agents run tools. It goes evenly to the tasks with a run open, and each task's part evenly to its open runs. See [splitting](inference/pods.md#splitting).

### Integration branch

The branch, in a repository of Codeman's on the runner, into which Codeman merges a [team's](#team) members' commits as they land. Each jail reads it, read-only; `apply` replays its commits on the task branch. See [how a team runs](tasks/teams.md#how-a-team-runs).

### Inference provider

Where an agent run's model is served, chosen with `provider`: `openrouter`, `runpod-pod`, `runpod-serverless` or `salad-pod`. It is not the Workload Identity provider. See [providers](settings/providers.md).

### Inference time

A second of a [pod](#pod) when it processes requests, from each one's forward to the engine to its end. It goes evenly to those requests, each one's part to its run. See [splitting](inference/pods.md#splitting).

### Instance

What serves one batch of a profile: a pod on `runpod-pod` or `salad-pod`, or as many tasks with an open run as the profile's most tasks on OpenRouter and Serverless. The profiles of a [group](#group) share one. `concurrency` caps how many run at once. See [concurrency](settings/profiles.md#concurrency).

## K

### Kept time

A second of a shared pod with no run open or waiting for its start, which goes to the tasks that keep the pod then. See [shared pods](inference/pods.md#shared-pods).

### Key encryption secret

`CODEMAN_KEY_ENCRYPTION_SECRET`: `open-key` encrypts the run's task key or run token with it, and Codeman's step in `agent` decrypts it. So the credential travels between jobs encrypted. See [secrets](security/secrets.md#key-encryption-secret).

### Key jobs

`open-key`, `close-key` and `release-pod`: the jobs that open and end runs' access to their models, and the only ones that hold OpenRouter's management key and the GPU account's key. See [jobs](runs/runs-and-jobs.md#jobs).

### Kind

What a profile's model makes: `text` for a language model, which serves the agent, or `image`, `video`, `speech`, `music` or `3d` for a [generator](#generator). Codeman infers it from the model, or reads the profile's `kind`. Not the kinds of [hosts](#hosts). See [groups](settings/profiles.md#groups).

### K/V cache

The engine's memory of the tokens that each request in progress holds, beside the model on the GPU. It grows with the parallel requests times the context. A quantized cache takes less memory, with some loss of precision. See [context and the GPU](settings/pod-engines.md#context-and-the-gpu).

## L

### Layer

One source of settings, in this order: Codeman's defaults, the organization's settings, `.codeman/settings.yml`, a manual run's inputs, the profile that applies, and a task's `/codeman set`. Each layer inherits what the layers before it resolve to, and may override any of it. See [settings](settings/reference.md).

### Lease

A task's hold in the pod registry: a creation lease on a pod's settings while the task creates the pod (5 minutes), a run lease while its run is open (as long as its budget reservation), or a keep lease after the run (15 minutes). The pool's keep lease, which no task owns, holds a pod handed over to ready tasks until one joins it (15 minutes). A pod that no unexpired lease holds is terminated. See [pods](inference/pods.md#leases).

### Ledger

The backend's records of agent runs and of what the jobs did, which the budgets read. See [the ledger](backend/backend.md#the-ledger).

### Ledger run

The ledger's document of one agent run, with its status, limit and cost. Its ID is `{workflow run}-{attempt}-{task}`. See [data layout](backend/data-layout.md).

### Leg

The nodes a trigger starts: its [entry](#entry) node, then the nodes after it in the pipeline, less the routed nodes the route did not choose. A run goes through it, one node after another, until a node stops the flow. See [entries](tasks/pipeline.md#entries).

## M

### Mac app

The [operator's](#operator) app for macOS, of which only the base is built: only an interface, which asks a [broker](#broker) of its own through a child process. It has its own [vault](#vault), apart from the one of a clone. Not a GitHub App. See [the Mac app](operator/mac-app.md).

### Maintainer

A user with admin or write permission on the repository; GitHub reports maintain as write. Only maintainers' issues are tasks, and only their comments count. See [commands](tasks/commands.md).

### Media stage

One of the four stages Codeman publishes to make one kind of media each with the generator tools: `image`, `video`, `audio` and `model-3d`. It is routed, and may be a [team's](#team) member. Without a tool of its kinds, its agent runs all the same, with a warning, and makes its files by other means. See [media stages](tasks/media-stages.md).

### Member

One of a [team's](#team) stages, run by its own agent, in its own jail, at the same time as the team's other members. Any stage that commits its work may be one, but `plan`, `route`, `review`, `merge`, `resolve-conflicts` and `preview`. See [members](tasks/teams.md#members).

### Merge agent

The agent of a [team](#team) that resolves the conflicts between its members' commits, and guides them through the [chat](#chat). Its stage is the built-in `merge`. See [the merge agent](tasks/teams.md#the-merge-agent).

### Management key

`CODEMAN_OPENROUTER_MANAGEMENT_KEY`: the OpenRouter key that creates, lists and changes the account's other keys. Only `open-key` and `close-key` hold it, to create and end [task keys](#task-key). The [operator's](#operator) is another key ([credentials](operator/credentials.md#openrouter)). See [secrets](security/secrets.md#openrouter-management-key).

### Manual run's inputs

The inputs of a manual run of `codeman.yml`: `model`, `task-budget`, `monthly-budget` and `max-runs`. They are the fourth [layer](#layer). Scheduled and comment runs have none. The `batch` input, set when another repository's batch starts the run, is only logged. See [layers](settings/reference.md#layers).

### Month

Always qualified, and always a calendar month in UTC. A ledger run counts in the month in which `select` picked it.

- The repository's month: what its runs spent, against `monthly-budget`.
- The organization's month: what all its repositories' runs spent, reconciled with the GPU accounts' billing, against `organization-monthly-budget`.

See [the three budgets](budget/budget.md#the-three-budgets).

## N

### Node

A job of the [pipeline](#pipeline) that calls Codeman's `stage.yml`: one [stage](#stage), named by it. It gives a `status` and a `result`. A [check node](#check-node) calls `check.yml`, and a [team](#team) `team.yml`. See [nodes](tasks/pipeline.md#nodes).

## O

### OIDC token

The token that GitHub gives a job granted `id-token: write`, which proves its repository and workflow. Only `select`, `open-key`, `close-key` and `release-pod` request it, to reach the [backend](#backend). See [access](backend/backend.md#access).

### Operation

What a program can ask of the [broker](#broker), by its name, such as `doctor`. Its class says what it needs: nothing more than an unlocked vault for a safe read, a [proof](#proof) for a sensitive read, a write or what costs money. It is not an [action](#action). See [classes](operator/security.md#classes).

### Operator

Codeman's programs on a person's own computer, which read how the services are set up: the [broker](#broker), the CLI and the [Mac app](#mac-app). It is not a person, and no part of a [workflow run](#workflow-run). See [the operator's security](operator/security.md).

### Operator App

The second GitHub App, read-only, through which a person signs in to the [operator](#operator): one for each [pool of organizations](#pool-of-organizations). No run uses it. It is not the [GitHub App](#github-app) that runs Codeman. See [the operator's credentials](operator/credentials.md#github).

### Operator's identity pool

The Google Cloud pool, apart from the [Workload Identity pool](#workload-identity-pool) of the jobs, whose provider accepts the tokens that a [vault](#vault) signs. Its identities may act only as the operator's read-only service account. See [the operator's credentials](operator/credentials.md#google-cloud).

### Organization's settings

The settings an organization shares with its repositories, in its `CODEMAN_SETTINGS` variable, which the template passes as `select`'s `settings` input. They are the second layer, and the only one that sets `organization-monthly-budget`, `pool` and `warm-pods`. See [shared settings](installation/shared-settings.md).

### Orphan pod

A pod of the [GPU account](#gpu-account) that Codeman created for the pool, or for the organization before pools, but that no live document of the [pod registry](#pod-registry) holds. `open-key` terminates it when it sweeps the account. Pods without Codeman's environment are never touched. See [sweeping orphans](inference/pods.md#sweeping-orphans).

## P

### Parallel requests

How many requests a pod's engine serves at once: Ollama's `num-parallel` or vLLM's `max-num-seqs`. Without one, it is the most tasks the pod's profile serves. See [parallel requests](settings/ollama.md#parallel-requests).

### Pinned pod image

The official image of an engine that pods run, pinned by its index digest in `ENGINE_RELEASES`, not the latest release. A new engine release reaches pods only once it is pinned. See [pod images](settings/pod-engines.md#pod-images).

### Pipeline

A repository's `codeman-task.yml`: the workflow that runs one [task](#task), which `codeman.yml` calls once per task `select` picked. Its jobs are [nodes](#node), and any job of the repository's own. `select` reads it from the default branch. See [the pipeline](tasks/pipeline.md).

### Pod

A GPU container that Codeman creates, from its engine's official image, to serve the pool's tasks with the same pod settings: a pod on Runpod, or a container group of one replica on Salad. It runs on the [hosts](#hosts) its settings allow. Runpod bills every second it exists, Salad every second its container runs. See [pods](inference/pods.md).

### Pod registry

The pool's documents of its pods in the backend: each pod's settings, capacity, batch, seats and leases. See [pods](inference/pods.md).

### Pod settings

The hash of what a pod serves: its model, GPU type, image and `pod-reuse`, its `hosts`, `priority` and `fit-margin` when not the provider's defaults, its engine's settings with their derived values, its [group's](#group) generators and their manifest, and what its [bootstrap](#bootstrap) downloads. Tasks share a pod only when their pod settings are the same. See [pods](inference/pods.md).

### Pool

Always qualified: a [Workload Identity pool](#workload-identity-pool) or the [operator's identity pool](#operators-identity-pool), in Google Cloud, or a [pool of organizations](#pool-of-organizations), in the settings.

### Pool of organizations

A closed list of organizations, set by `pool` in their settings, that share the board, the batches, the pod registry and one Runpod account. Without `pool`, an organization is a pool alone. See [pools](runs/batches.md#pools).

### Profile

An entry of `profiles`: a name, profile conditions, and the provider, model and provider settings it changes. The list is an order of preference: the first profile whose conditions hold, and that can serve now, applies to an agent run, else its [fallback](#fallback). See [profiles](settings/profiles.md).

### Profile condition

A profile's `stages`, `tasks`, `min-tasks`, `max-tasks`, `min-stages` or `max-stages`, which decide when it applies. It is not an attribute condition. See [conditions](settings/profiles.md#conditions).

### Proof

What shows the [broker](#broker) that the person agreed to one [operation](#operation) with its exact arguments: a code made with the [proof key](#proof-key) over the request. It works once, for two minutes. See [proofs](operator/security.md#proofs).

### Proof key

The key that makes [proofs](#proof), derived from the vault's password or from the [Touch ID key](#touch-id-key). It does not open the [vault](#vault). See [keys](operator/vault.md#keys).

### Provider

Always qualified: an [inference provider](#inference-provider), in the settings, or the [Workload Identity provider](#workload-identity-provider), in Google Cloud. The provider of the [operator's identity pool](#operators-identity-pool) is always called the operator's.

### Provider settings

The settings that only some [inference providers](#inference-provider) take: `engine`, `gpu`, `endpoint`, `pod-reuse`, `hosts`, `priority` and `fit-margin`, and the [engine blocks](#engine-block). A layer or profile that names another provider keeps none of the inherited ones. See [provider settings across layers](settings/provider-settings-across-layers.md).

## R

### Release policy

What `open-key` checks of the releases a pod would run, before any pod: their age, their advisories and their provenance. See [release policy](security/release-policy.md).

### Reservation

Always qualified. A budget reservation is a run's limit, which `open-key` writes in the ledger before it opens the run ([budget](budget/budget.md)); a batch reservation is a task that another repository's batch reserved for this repository's next run ([reservations](runs/batches.md#reservations)).

### Resume point

The [node](#node) a task resumes at in a run: a trigger's [entry](#entry), or where its record says it stopped. See [the resume point](tasks/pipeline.md#the-resume-point).

### Review round

One `changes` from review, which counts as one of review's [runs in a row](#runs-in-a-row). See [runs in a row](tasks/stages.md#runs-in-a-row).

### Routed stage

A stage that the routing stage may choose: web, design, code, test, review, which always runs last, the [media stages](#media-stage), [`assets`](#assets-stage), or a stage of the repository's own whose [contract](#contract) says `routed: true`. See [routing](tasks/stages.md#routing).

### Run

Always qualified: a [workflow run](#workflow-run), an [agent run](#agent-run), a [ledger run](#ledger-run) or a [gateway run](#gateway-run). A request on a Serverless endpoint's queue is a [Serverless job](#serverless-job).

### Run token

The random token of an agent run on a self-hosted gateway, in place of a task key. It opens only its own gateway run, and ending that run revokes it. See [the gateway](inference/self-hosted.md#the-gateway).

### Runpod API key

`CODEMAN_RUNPOD_API_KEY`, the key of the [GPU account](#gpu-account); the docs also call it the account key or the GPU account key. Only the [key jobs](#key-jobs) hold it: to create and end pods, derive their [admin tokens](#admin-token), and read the account's billing. See [secrets](security/secrets.md#runpod-api-key).

### Run's cap

The most tasks a [workflow run](#workflow-run) takes: the largest `tasks` or `max-tasks` of the profiles, or 10 when a profile has `min-tasks` alone. It is 1 when no profile has a [count](#count). A pod's parallel requests default to it when its profile names no `tasks` or `max-tasks`. See [parallel requests](settings/pod-engines.md#parallel-requests).

### Runs in a row

A node's runs that did not finish it, one count per node: `partial` or out of time, and review's `changes`. The `max-runs`th blocks the task. A node's count starts over when it finishes, and every node's when a `fix` or `continue` request resumes the task. See [runs in a row](tasks/stages.md#runs-in-a-row).

## S

### Salad API key

`CODEMAN_SALAD_API_KEY`, the key of a Salad user, which reaches every organization and project the user belongs to. Only the [key jobs](#key-jobs) hold it, with the variables `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`: to create and delete pods and derive their [admin tokens](#admin-token). No pod gets it. See [secrets](security/secrets.md#salad-api-key).

### Sandbox

How the agent job isolates the agent: it runs as the `codeman-agent` user, without `sudo`, on a copy of the checkout, with a rebuilt environment, in a jail where the rest of the machine is read-only. It protects the job's credentials and the runner's files, not the network. See [agent sandbox](runs/agent.md#agent-sandbox).

### Seat

A task's position on a pod, given when the task first joins it and kept for the pod's life. The gateway names the task's runs by it. A [team's](#team) agents share their task's seat, each with its own run. See [shared pods](inference/pods.md#shared-pods).

### Secure Cloud

Runpod's certified data centers, the `secure` kind of [hosts](#hosts). Codeman creates Runpod pods there unless `hosts` allows Community Cloud. A [Serverless endpoint](#serverless-endpoint) runs where the maintainer who created it chose, which Runpod's API does not report. See [self-hosted inference on Runpod](installation/runpod.md).

### Serverless endpoint

A Runpod endpoint that a maintainer creates from Runpod's vLLM worker, named by the `endpoint` setting of `runpod-serverless`. Its workers start on demand. The gateway queues each request on it as a [Serverless job](#serverless-job). See [Serverless](inference/serverless.md).

### Serverless job

One request that the gateway queues on a Serverless endpoint (`/run`), then reads until it ends. It is not a workflow job. See [Serverless](inference/serverless.md).

### Serverless key

`CODEMAN_RUNPOD_SERVERLESS_KEY`, a Runpod key restricted to the [Serverless endpoint](#serverless-endpoint). Only Codeman's step in `agent` holds it, for the gateway; the agent gets only its [run token](#run-token). See [secrets](security/secrets.md#runpod-serverless-key).

### Service account

The backend's Google Cloud identity, `codeman@<project ID>.iam.gserviceaccount.com`, with the Cloud Datastore User role. Jobs act as it for an hour, through Workload Identity Federation; it has no stored key. See [access](backend/backend.md#access).

### Settings key

The hash of what serves a task at a [count](#count): the profile, provider, model and provider settings, and on a pod the parallel requests. Tasks with the same count and settings key form a [batch](#batch). It is not an OpenRouter key, nor the [pod settings](#pod-settings), which also hash the image. See [forming batches](runs/batches.md#forming-batches).

### Stage

A step of a task that an agent runs: one of Codeman's seven, `plan`, `route`, `web`, `design`, `code`, `test` and `review`; one Codeman publishes for a pipeline to place, such as `resolve-conflicts`, `docs`, `preview`, the [media stages](#media-stage) or [`assets`](#assets-stage); or one of the repository's own, named in its pipeline. Each is one [node](#node) of the pipeline, and has [instructions](#stage-instructions). Every agent run is a stage; recording answers and accepting workflows are not. See [stages](tasks/stages.md).

### Stage instructions

A stage's Markdown file: its body tells the agent the stage's work, and its front matter is its [contract](#contract). Codeman's built-ins are in `stages/`; a repository overrides, extends or adds stages in `.codeman/stages/`, or with a node's `instructions`. See [stage instructions](tasks/stage-instructions.md).

### Staged workflow

A workflow file that the agent wrote under `.github/workflows/`, which `apply` commits under `.codeman/workflows/` instead. It reaches `.github/workflows/` only when a maintainer accepts it with `/codeman accept-workflows`. See [on-demand workflows](runs/changes.md#on-demand-workflows).

### Start time

The seconds from a [pod's](#pod) creation, or from when Salad began billing it, to its first run's start on the [gateway](#gateway): the model's download and load. They go evenly to the runs that waited for the pod. See [splitting](inference/pods.md#splitting).

### Status comment

The comment that Codeman keeps up to date on a task's issue, also called its panel: where the task is, what comes next, and what it spent. It holds the task record. See [comments](tasks/comments.md#status-and-run-comments).

### Store

The interface through which the steps read and write the backend, with transactions; on Firestore, or in memory for tests. See [the store](backend/backend.md#the-store).

## T

### Task

An open issue with the `codeman` label, opened by a maintainer. See [task lifecycle](tasks/lifecycle.md#tasks-and-states).

### Task branch

The branch of a task's work, `codeman/<issue>-<slug>`, where Codeman commits the plan and the agent's changes. See [planning](tasks/stages.md#planning).

### Task key

The OpenRouter key of one agent run, limited to what remains of the task's budget and disabled when the run ends. It is named `codeman/<owner>/<repo>/<issue>/<run>`. See [OpenRouter](inference/openrouter.md).

### Task record

The task's state beyond its labels, such as its branch, decisions, answers and spend, and each node's status, outputs and runs, kept in a hidden block of the status comment. See [comments](tasks/comments.md#status-and-run-comments).

### Task's commands

The `/codeman set` commands of a [task](#task), in its issue's description and comments: the sixth [layer](#layer). They set only `model`, `task-budget`, `max-runs`, `language` and `gpu`, and the last one for a setting wins. See [layers](settings/reference.md#layers).

### Team

A [node](#node) that calls Codeman's `team.yml`: several stages at once, its [members](#member), each by its own agent, with a [merge agent](#merge-agent) and a [chat](#chat). It is named by its `team` input. See [teams](tasks/teams.md).

### Template version

The version of the workflow templates a repository copied, which they pass to Codeman's workflows, and those to every Codeman step, as `template-version`. A Codeman commit that expects another version fails at its first job. See [template version](development/guide.md#template-version).

### Tool's pod

A pod that serves a generator outside the agent's [instance](#instance): its [group's](#group) pod, or a pod of generators only. `open-key` opens a run on it beside the agent's, with its own token and limit. See [a tool's pod](inference/pods.md#a-tools-pod).

### Top level

The settings outside `profiles`; for a run, what the first four layers resolve to, which is each profile's base. With a `model`, it serves the agent runs that no profile serves. See [settings](settings/reference.md).

### Touch ID key

The random key that the [Mac app](#mac-app) keeps in the Mac's keychain, readable only after Touch ID. It unlocks the [vault](#vault) and makes [proofs](#proof), as the password does. See [from Touch ID](operator/security.md#from-touch-id).

## U

### Untracked time

The part of a pod's life, at its price, that no ledger run counts, such as the time after its tasks' last closes. It counts only in the organization's month. See [self-hosted runs](budget/spend.md#self-hosted-runs).

## V

### Vault

The encrypted file, on a person's own computer, with the credentials the [operator](#operator) uses. Only the [broker](#broker) opens it, with the password or Touch ID. It holds none of the secrets of Codeman's jobs. See [the vault](operator/vault.md).

### Version

Always qualified: [Codeman's commit](#codemans-commit), the [template version](#template-version), or a [pinned pod image](#pinned-pod-image).

## W

### Waiting time

How long a request waits in a pod's [gateway](#gateway) for one of the engine's [parallel requests](#parallel-requests) to free up. It costs nothing, and the run comment reports it. See [the queue](inference/self-hosted.md#the-queue).

### When

A node's input that GitHub evaluates before the node starts. When it is false, the node is idle in the run; a node due next is skipped, and the next node of its leg becomes due. See [`when`](tasks/checks-and-hooks.md#when).

### Workflow run

One run of the `codeman.yml` workflow: `select`, then each task it picked through its pipeline, at once, each ending with its own `next-run`. A repository may have several active at once, one `select` at a time, and at most as many tasks as the profiles' counts allow, which [claims](#claim) keep apart. See [runs](runs/runs-and-jobs.md#runs).

### Workload Identity pool

The Google Cloud pool, `codeman`, whose identities may act as the backend's service account. It is not a pool of organizations, nor the [operator's identity pool](#operators-identity-pool). See [installation](installation/setup.md#4-set-up-the-backend).

### Workload Identity provider

The pool's OIDC provider, `github`, which admits the GitHub tokens that pass its attribute condition. It is not an inference provider. See [installation](installation/setup.md#4-set-up-the-backend).
