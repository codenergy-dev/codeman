# Pods

With `provider: runpod-pod` or `salad-pod`, Codeman creates [pods](../glossary.md#pod) on Runpod or Salad, and shares each among the tasks that run on the same settings. On Salad, a pod is a container group of one replica. This page explains how pods are shared, held and ended.

Codeman keeps a [pool](../glossary.md#pool-of-organizations)'s pods in its [pod registry](../glossary.md#pod-registry), in the [backend](../backend/backend.md) (`pools/{pool}/pods`). Each pod has a document with:

- the [pod settings](../glossary.md#pod-settings) it serves;
- the GPU account's fingerprint;
- its [capacity](../glossary.md#capacity) and [batch](../glossary.md#batch);
- the [leases](../glossary.md#lease) of the tasks that use or keep it.

The fields are in [data layout](../backend/data-layout.md#pod-registry). The choices were made in the [pod registry plan](../plans/2026-10-07-pod-registry.md) and the [plan for GPU batches across repositories](../plans/2026-10-13-gpu-batches-across-repositories.md), which record their decisions.

## Shared pods

The pool's tasks whose pod settings are the same share one pod, whether they run at once or one after another, in any of its repositories ([decision 2 of the pod registry plan](../plans/2026-10-07-pod-registry.md)), up to the pod's capacity. Each task keeps its own run, token, limit and share.

### Capacity

A pod's capacity is its [parallel requests](../glossary.md#parallel-requests): the `OLLAMA_NUM_PARALLEL` or the `max-num-seqs` it gets, the profile's count by default.

- A pod takes a task only while its unexpired run leases, and the tasks of its [batch](../runs/batches.md#on-the-pod) that have not joined, are fewer than its capacity.
- A task of its batch always joins it.
- A task that finds every pod of its settings full creates another, while its profile's [concurrency](../settings/profiles.md#concurrency) allows. So two batches of 4 on the same settings get two pods with `concurrency: 2`, and one after the other with the default of 1.
- At the cap, `open-key` creates no pod: it refuses the run as `concurrency-reached`, and the task waits for a seat.
- A [group's](../settings/profiles.md#groups) pod whose generators swap with its model takes one task at a time ([a group's pod](#a-groups-pod)).

### A group's pod

A profile of a [group](../settings/profiles.md#groups) on a pod gets the group's pod: its model is the primary engine, and the pod also serves every generator of the group, whatever their conditions.

- **Its manifest** lists those generators, by kind and model; the pod's document records it, with whether they swap.
- **One hash per group:** the generators are part of the [pod settings](#claiming), so a pod serves only its own group. A pod without generators keeps its hash.
- **Coexist or swap**, decided by `open-key` before any pod:

  | When | The services | Capacity |
  | --- | --- | --- |
  | The model's K/V cache at its context, the floor by default, and [what the generators need](#what-the-generators-need) fit the GPU beside the model's weights, by [Codeman's estimate](../settings/pod-engines.md) | Coexist: the engine keeps that need free ([side by side](#side-by-side)) | As above |
  | Otherwise, as for a generator whose peak alone exceeds the GPU's memory, or when Codeman cannot estimate the model, or a generator's peak is unknown | Swap: the model unloads while a generator runs | 1 task |

- **In practice,** with a model of about 1 GB, all five of the manifest's generators coexist on 48 GB and up, the four without the video on 24 GB, and speech alone on 16 GB.
- **A peak never refuses a pod** (decision 35 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)): it is measured at the generator server's defaults, and a smaller job may fit. A job too large for the GPU fails with its own out-of-memory error.

- **What it downloads**, resolved by `open-key` before any pod: Codeman's [generators manifest](../development/dependencies.md#re-lock-the-generators), `generators/manifest.json`, names Python, each family's wheel locks for `cpu` and `cu130`, and each model's files at a pinned revision, all by URL and SHA-256. The [release policy](../security/release-policy.md#a-groups-generators) checks the families' whole tree. The pod gets the manifest's URL at Codeman's commit and its SHA-256, and the models it serves, in `CODEMAN_GENERATORS`, within Salad's 1,000 characters per variable; the gateway downloads and checks the rest in its [third stage](#the-third-stage), each generator once a run that may use it opens. The manifest's SHA-256 is part of the pod settings.
- **What serves them:** Codeman's [generator server](generator-server.md), one process per family, which the gateway's [supervisor](#the-supervisor) starts and alone reaches.

> [!NOTE]
> The generators' peaks are measured by the live checks of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md) (steps 24 and 25), from [PyTorch's own peak](generator-server.md#the-gpus-memory), and so is what each holds while idle. No pod has run its services side by side on a real GPU yet: step 27's check is the first.

### A tool's pod

A generator profile whose tool the agent's instance does not serve, on a pod outside the agent's group, is a pod of its own in the run ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decision 4 and step 10b). The agent may run anywhere: on OpenRouter, Serverless or another pod.

- **Which pod:** its group's, with the same settings hash as that group's agent runs, when the group's first profile is a language model; otherwise a pod of **generators only**: no engine (`CODEMAN_ENGINE` is `none`), its generators alone, and `generators-only` in its hash.
- **Its capacity**, generators only: the profile's tasks. Its generators coexist when [what they need](#what-the-generators-need) fits the GPU, and swap among themselves otherwise. Either way, one job runs at a time.
- **Its run:** `open-key` opens it beside the agent's, at the same time, with its own token, limit and [ledger run](../budget/budget.md#tools-pods). The agent job gets its gateway's URL and its token, [encrypted](../security/secrets.md); `close-key` ends it, and `release-pod` releases its kept pod, as the agent's.
- **When it cannot open:** the agent goes without that tool, with a warning. A [media stage](../tasks/media-stages.md#when-its-agent-does-not-run) does not run: `open-key` ends what it opened and fails. Codeman does not fall back to another tool profile.

> [!NOTE]
> `select` admits a task by its agent's seats only: a tool's pod at its profile's `concurrency` refuses that tool, and the agent goes without it.

### Seats

The registry gives each task a [seat](../glossary.md#seat) on the pod when it first joins it, for the pod's life. The [gateway](../glossary.md#gateway) names the task's runs by it, so two repositories' tasks with the same issue number never mix.

### Starting

Each task starts its own run on the pod, with its own token and limit.

- A task that waited for the pod's start shares it: its run's cost starts with the pod's creation. On Salad, it starts when Salad began billing the pod, when Salad tells it ([spend](../budget/spend.md#the-months)).
- A task that joins a pod already serving starts then, on every provider.

### Splitting

The gateway splits each second of the pod by what used it ([plan to count a pod's cost by its requests](../plans/2026-12-04-count-a-pods-cost-by-its-requests.md)). Each second is of one kind, at the pod's price:

| The second | Goes to | Figure |
| --- | --- | --- |
| Requests are processed | Evenly among those requests; each one's part to its run | [Inference time](../glossary.md#inference-time) |
| Runs are open, and no request is processed | Evenly among the tasks with a run open; each task's part evenly among its open runs | [Idle time](../glossary.md#idle-time) |
| No run is open yet, and runs wait for the pod's start | Evenly among the runs that wait | [Start time](../glossary.md#start-time) |
| No run is open or waits | Evenly among the tasks that keep the pod | [Kept time](../glossary.md#kept-time) |
| Nobody uses or keeps the pod | No task | [Untracked time](../glossary.md#untracked-time) |

- **A request is processed** from when the gateway forwards it to the engine to its end. Its time in [the gateway's queue](self-hosted.md#the-queue) before that, its [waiting time](../glossary.md#waiting-time), costs nothing.
- **A generator's job is a request** of its run, processed from when it takes its place to its end ([generators on the pod](#generators-on-the-pod)).
- **A generator's preparation** runs while the runs that asked for it are open: its seconds are split as any other, mostly as idle time. A generator no run asks for costs nothing ([the third stage](#the-third-stage)).
- **A request counts while its run is open.** One that still streams after its run ended or stopped costs nothing more.
- **A team's agents** each have a run: each pays its own requests, and they share their task's part of an idle second.
- **The parts add up.** Each second some run or keeper covers is split whole, so the runs' and keepers' parts add up to the pod's price over that time.
- **The start** is the time from the pod's creation, or from when Salad began billing it, to its first run's start on the gateway: the model's download and load. A run that joins the pod while another is open pays nothing for the seconds before its own start.

For example, a pod starts in 4 minutes for task A's run and task B's, which waited for it: each counts 2 minutes of start. Then for 10 minutes A's requests are processed for 3 minutes, B's for 2, both at once for 1, and none for 4. A counts 3 + 0.5 minutes of inference and 2 of idle time; B 2 + 0.5 of inference and 2 of idle. Then A's run closes and A keeps the pod for 2 minutes while B's run goes on: B counts those 2 minutes, as inference or idle. Then B closes too, and both keep the pod for 1 minute with no run: each counts 30 seconds of kept time.

The gateway measures the runs' parts and the kept time, since it sees every request. `release-pod` releases the task on the gateway before it ends the task's keep lease.

### Keeping

A kept pod serves the next run on its settings, whichever task kept it, of whichever repository of the pool. Keep leases do not count against its capacity, so a kept pod also serves the next batch.

A pod is kept only for runs that will use it ([plan for keeping pods only for runs that will use them](../plans/2026-11-27-keep-pods-only-for-runs-that-will-use-them.md)):

| When | The pod |
| --- | --- |
| The task goes on to another run, on a node whose settings may run on the pod's key | Stays under the task's keep lease. The task's next run starts at once ([the next run](../runs/runs-and-jobs.md#the-next-run)) |
| The task does not go on, or goes on to a node that runs on other keys only, as on OpenRouter, and a batch on the pod's key would take ready tasks of the pool now | Goes to them, under a pool keep lease ([handing a pod over](../runs/batches.md#handing-a-pod-over)) |
| Neither, and no other task uses or keeps it | Is terminated |

`apply` reads the keys the node due next may run on: at each count, its agents' profiles' keys when a pod serves them, and their own tools' pods' keys. It outputs them as `next-keys`, which `release-pod` compares with each kept pod's key, the agent's and its tools' ([decision 6 of the plan to stop pods nobody uses sooner](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)). When `apply` cannot read them, as when a profile's kind cannot be inferred, it outputs none, and the pods stay kept, as before.

`select` also leaves out the seats of a pod whose leases all expired, and prefers a later profile's live pod to a new pod of an earlier one ([warm pods first](../settings/profiles.md#warm-pods-first)).

## Leases

A task holds one lease on a pod at a time. The pool holds at most one, the pool keep lease, which no task owns.

```mermaid
stateDiagram-v2
  [*] --> run: open-key joins or creates the pod
  run --> keep: close-key, with pod-reuse task, when the gateway answered
  run --> [*]: close-key, with pod-reuse run or a silent gateway
  run --> [*]: its reservation expires
  keep --> run: the task's next run joins the pod
  keep --> pool: release-pod, when ready tasks of the pool take the pod
  keep --> [*]: release-pod, 15 minutes, or the sweep
  pool --> [*]: a task joins the pod, or 15 minutes
```

| Lease | Taken by | Lasts | Ends when | Counts against capacity |
| --- | --- | --- | --- | --- |
| Creation | The `open-key` that creates the pod, on its settings | 5 minutes | The pod is registered; or it expires, as when its job died, and the next task takes it | Not a run lease |
| Run | `open-key`, when it joins or creates the pod | As long as the run's [budget reservation](../budget/budget.md#expiry): an hour past the `agent` job's timeout | `close-key` turns it into a keep lease or drops it | Yes |
| Keep | `close-key`, with `pod-reuse: task` (the default) and a gateway that answered | 15 minutes | `release-pod`, the task's next run, its expiry, or the sweep when the task now runs on other settings | No |
| Pool keep | `release-pod`, when its release would end a serving pod that ready tasks of the pool take ([handing a pod over](../runs/batches.md#handing-a-pod-over)). Its holder is `pool`, not a task | 15 minutes | The first task that joins the pod, or its expiry | No |

- `release-pod` ends the task's keep lease when `apply` says the task does not go on: it is not ready, routing or in a routed stage. When that would end the pod, it first looks for ready tasks of the pool that a batch on the pod's key takes now, and hands the pod over to them with a pool keep lease.
- No task counts the pool keep lease's time: `release-pod` released the task on the gateway first. It is the pod's [untracked time](../budget/spend.md#untracked-time).
- A keep lease and a pool keep lease record when they began (`from`). The `open-key` that joins the pod and drops one logs how long the pod waited since: `Pod … waited 2.0 minutes for this run since the task's run that kept it closed.` These measures are for shortening the 15 minutes later ([decision 5 of the plan to stop pods nobody uses sooner](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)).
- The job that leaves no unexpired lease on the pod ends it in the registry and terminates it. That is `close-key` with `pod-reuse: run` or when the gateway does not answer, or `release-pod`. `close-key` never hands a pod over: with `pod-reuse: run` a pod ends with its runs, and a silent gateway abandons it.
- A pod whose gateway did not answer a close, or that a task could not join, takes no new task. It stays while other leases hold it.
- When the job cannot reach the registry, the pod stays. It terminates itself once no run uses it, after 15 idle minutes ([self-termination](#self-termination)).

## Timers

| Timer | Value |
| --- | --- |
| Creation lease | 5 minutes |
| Claims while another task creates the pod | Every 10 seconds, 40 claims at most: about 7 minutes |
| Run lease | An hour past the `agent` job's timeout: 2 hours 10 minutes with the default [agent time](../settings/reference.md#agent-time) |
| Keep lease, and pool keep lease | 15 minutes |
| The model served | Within 25 minutes of the pod's creation; on Salad, of its last [move to another node](#a-slow-node); on Runpod, of the creation of the pod that [replaced a slow one](#a-slow-runpod-host) |
| A Salad node's download of the image | 2 minutes per GB of its compressed size; its pace judged after 5 minutes ([a slow node](#a-slow-node)) |
| A Runpod pod's gateway's first answer | Within 2 minutes per GB of the image's compressed size of the pod's creation ([a slow Runpod host](#a-slow-runpod-host)) |
| A Runpod pod's image starts downloading | Read once, 2 minutes after the pod's creation ([a slow Runpod host](#a-slow-runpod-host)) |
| A failed start reported | 2 minutes, then the pod terminates itself |
| A pod with no run served | 15 minutes, then it terminates itself; 5 minutes when its runs were all stopped for their jobs' silence |
| The agent job's [signs of life](#signs-of-life) | Every minute, from its `agent` step's start to its end |
| A run that signed its life, without a sign since | 5 minutes, then the gateway stops it |
| A run without a request, before its first sign or when its client asked for no signs | 30 minutes, then the gateway stops it |
| The gateway's checks of its runs and its pod | Every 15 seconds |
| `close-key`'s calls to `/admin/end` | 3 tries, 5 seconds apart |

## How it works

### The registry

```mermaid
stateDiagram-v2
  [*] --> creating: a task takes the creation lease
  creating --> serving: the pod exists and its ID is registered
  creating --> ended: the creation lease expired, or the pod was not created
  serving --> abandoned: the gateway missed a close, or a task could not join
  serving --> ended: no unexpired lease, or the pod stopped, failed or is gone
  abandoned --> ended: no unexpired lease, or the pod stopped, failed or is gone
  ended --> [*]
```

| Status | Takes new tasks | Meaning |
| --- | --- | --- |
| `creating` | No: tasks wait for it while it has room | A task holds the creation lease; the pod has no ID yet |
| `serving` | Yes, while it has room | The pod serves its settings' tasks |
| `abandoned` | No | Its gateway did not answer a close, or a task could not join it; it stays while other leases hold it |
| `ended` | No | `live` is false; the job that ended it terminated it. A pod that did not serve its model ends too |

A creator writes its pod's document before it creates the pod. The document stays after the pod ends, as its record.

### Opening a run

```mermaid
sequenceDiagram
  participant K as open-key
  participant R as Runpod or Salad
  participant P as Pod registry
  participant G as Pod gateway
  K->>K: Check the pod's releases: a block stops the run
  K->>R: List the account's pods
  K->>P: Read the pool's live pods
  K->>R: Terminate the orphans
  loop Every 10 s, 40 claims at most
    K->>P: Claim the settings, in a transaction
    alt A serving pod has room
      P-->>K: Join, with a run lease and a seat
    else Another task holds the creation lease
      P-->>K: Wait
    else
      P-->>K: Create, with the creation lease
    end
  end
  opt Create
    K->>R: Create the pod
    K->>P: Register its ID, now serving
  end
  K->>G: Poll /health, up to 25 minutes from the pod's creation
  K->>G: POST /admin/run with the token's hash, the limit, the seat and the tools' kinds
  K-->>K: Encrypt the token, output the gateway's URL
```

#### Sweeping orphans

`open-key` first lists the account's pods, then reads the registry's live pods of its account.

| Pod found | Action |
| --- | --- |
| A pod of its pool (`CODEMAN_POOL`) that no live document holds | Terminated |
| The organization's pod from before pools: `CODEMAN_ORGANIZATION`, or `CODEMAN_REPOSITORY` of one of its repositories, without `CODEMAN_POOL`. No registry reads it any more | Terminated |
| A pod the organization created for another pool, when that pool's registry does not hold it either | Terminated |
| A registry pod whose leases all expired, or that stopped or failed | Ended in the registry, and terminated |
| A registry pod whose creation lease expired | Ended in the registry |
| A registry pod the provider no longer has | Leaves the registry |
| This task's keep lease on a pod of other settings, as after a model change | The lease is dropped |
| A pod without Codeman's environment, another pool's that another organization created, or a pod of another account | Never touched |

Each termination is logged with its reason, and recorded as a `pod-terminated` event, with the pod's life. The sweep lists pods before it reads the documents, and a creator writes its document first, so a pod being created is always held. A document being created holds every pod of its nonce, as while its creator [replaces a slow Runpod pod](#a-slow-runpod-host) with a new one that the document does not name yet.

A Salad pod that [ended itself](#self-termination) has its life end at its instance's stop, not at the sweep, when Salad still tells it ([untracked time](../budget/spend.md#untracked-time)).

#### Claiming

In one store transaction, `open-key` reads the live pods of its pod settings on its GPU account. The settings are a hash of:

- the model, GPU type, image and `pod-reuse`;
- the gateway's SHA-256, the bootstrap's command and Node.js's tarball, so pods with different gateways never mix;
- `hosts`, `priority` and `fit-margin`, only when they differ from the provider's defaults, so pods from before them keep their hash;
- for an Ollama pod, the [Ollama settings](../settings/ollama.md) when there are some, the derived `num-parallel` included;
- for a vLLM pod, the engine and its [vLLM settings](../settings/vllm.md), the derived `max-num-seqs` included;
- for a [group's pod](#a-groups-pod), its generators, by kind and model, only when it has some.

The account is its fingerprint: an HMAC of a fixed label with the account key. On Salad, whose key reaches several organizations, the label also names the organization and the project, so pods of two projects never mix. Then `open-key` does one of four things:

1. It joins the oldest pod that serves the settings and has room, with a run lease ([shared pods](#shared-pods)).
2. While another task holds the settings' creation lease, it waits, and claims again every 10 seconds.
3. When the live pods of its batch key are as many as its `concurrency`, it refuses the run, at no cost ([concurrency](../settings/profiles.md#concurrency)).
4. Otherwise, it takes the creation lease, for 5 minutes, and creates the pod.

Tasks that claim at once see each other's writes, or run their transaction again: one creates, the others wait for its pod. A pod created after its creator's lease was taken is terminated, and its creator joins the other.

A task claims 40 times at most, counting its waits and the pods it could not create or join. Its waits for another task's creation so add up to about 7 minutes at most. Then `open-key` fails, and the task becomes `codeman:blocked` ([budget](../budget/budget.md#outcomes-of-open-key)).

#### Creating

Before creating it, `open-key` estimates whether the model and its cache can fit the GPU, for [vLLM](../settings/vllm.md#the-fit-estimated) and [Ollama](../settings/ollama.md#before-the-pod-is-created): a model that cannot fit even by an optimistic bound fails the run with no pod created, as a failed start.

The pod runs the official image of its [engine](../glossary.md#engine), pinned by digest, or the `pod-image` input's for Ollama ([pod images](../settings/pod-engines.md#pod-images)), on a [kind of host](../settings/providers.md#hosts) that `hosts` allows:

| Provider | Where |
| --- | --- |
| `runpod-pod` | The first cloud of `hosts`, Secure or Community, that offers the GPU and has room. With one kind, the pod is created there without asking |
| `salad-pod` | A container group of one replica, in the account's organization and project, on the GPU class `gpu` names, at the settings' `priority`. Its restart policy is `never`, and its Container Gateway, without Salad's authentication, reaches the gateway, which the run tokens guard |

> [!NOTE]
> Salad's API answers 502, 503 or 504 for a moment at times; the pod check's end once got `504` from a `DELETE`. Codeman's Salad adapter (`saladFetch` in [`salad.ts`](../../src/inference/salad.ts)) tries a `GET` or a `DELETE` that gets one of them, or that fails on the network, 3 more times, after 2, 4 and 8 seconds; its error then says "failed with 504 after 4 tries". A `POST` is never tried again: it may have created a group or moved an instance. A `404` still means no such group.

Its command, in place of the image's, is the [bootstrap](../glossary.md#bootstrap). Its environment holds:

| Variable | Value |
| --- | --- |
| `CODEMAN_MODEL`, `CODEMAN_ENGINE` | The model and the engine |
| `CODEMAN_ADMIN_SHA256` | The admin token's hash |
| `CODEMAN_START_BY`, `CODEMAN_KEPT_IDLE_MINUTES`, `CODEMAN_RUN_IDLE_MINUTES` | Its limits ([timers](#timers)) |
| `CODEMAN_START_WITHIN_MINUTES` | On Salad only: 25, its limit from its container's start ([self-termination](#self-termination)) |
| `CODEMAN_OLLAMA` | An Ollama pod's settings, only when there are some |
| `CODEMAN_GPU_MEMORY_GB` | An Ollama pod's GPU memory: from Runpod's catalog, or from the Salad class's name, such as `(24 GB)` |
| `CODEMAN_VLLM` | A vLLM pod's settings |
| `CODEMAN_FIT` | The context that fitted the same settings before, from the [cache of fits](../glossary.md#cache-of-fits), less [the margin](../settings/pod-engines.md#the-margin) when the GPU's memory bounded it, when there is one; for Ollama, with its model's digest |
| `CODEMAN_ORGANIZATION`, `CODEMAN_POOL` | The creating organization and its pool |
| `CODEMAN_ACCOUNT` | The account's fingerprint, never the key |
| `CODEMAN_POD_SETTINGS`, `CODEMAN_NONCE` | The settings' hash and the document's nonce |
| `CODEMAN_BOOTSTRAP_NODE_URL`, `CODEMAN_BOOTSTRAP_NODE_SHA256` | Node.js's tarball, and the SHA-256 it must have |
| `CODEMAN_BOOTSTRAP_GATEWAY_URL`, `CODEMAN_BOOTSTRAP_GATEWAY_SHA256` | `dist/gateway.js` on `raw.githubusercontent.com`, at the commit of the `open-key` that creates the pod, and the SHA-256 it must have |
| `CODEMAN_GENERATORS` | A [group's pod](#a-groups-pod) only: the generators manifest's URL at the same commit, its SHA-256, and the models the pod serves, as JSON |
| `CODEMAN_GENERATORS_SWAP` | A group's pod only: `1` when its services swap, `0` when they coexist |
| `CODEMAN_GENERATORS_PEAK_BYTES` | A group's pod whose services coexist only: [what its generators need](#what-the-generators-need), which its engine keeps free ([side by side](#side-by-side)) |
| `CODEMAN_VLLM_WEIGHTS_BYTES` | A vLLM group's pod only: its weights' bytes, as `open-key` summed them on Hugging Face ([vLLM's sleep](#vllms-sleep)) |
| `CODEMAN_HOST_MEMORY_GB` | A group's pod only: the host memory it asked for, in GB, which tells whose fault a generator the host's memory killed is ([the host's memory](#the-hosts-memory)) |
| `CODEMAN_VLLM_SWAP` | `restart`, from the [`generate` check](../development/e2e/suite.md#the-generate-check) only: vLLM stops for each swap rather than sleep |

A group's pod's disk also holds its generators: their models' files, and 16 GB per family for its wheels.

A vLLM pod also gets a container disk sized for its model, and `open-key` checks that Hugging Face serves the model publicly. Its host's CUDA must be 13.0 or newer ([vLLM settings](../settings/vllm.md#cuda)), and so must a [group's pod's](#a-groups-pod), whatever its engine, for its generators' torch:

- **On Runpod,** the pod asks for such a host (`minCudaVersion`), and `open-key` checks that one has room. Otherwise it stops the run, at no cost.
- **On Salad,** which cannot pick hosts by CUDA version, the gateway reads the driver's version before it starts vLLM, and before it downloads the generators' wheels and models, at the first preparation. An older one fails the pod's start, or its generators ([the third stage](#the-third-stage)).

On any provider, the gateway reads `nvidia-smi` once, for every use above, and logs what it says of the driver once ([decision 28 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)):

| `nvidia-smi` gives | The pod's log shows |
| --- | --- |
| Both versions | "The host's driver is 581.57, for CUDA 13.0." |
| WSL2's header, as on a Salad host: `KMD Version: 621.40  CUDA UMD Version: 13.5` | The same, from those: "The host's driver is 621.40, for CUDA 13.5." |
| No CUDA version | "The host's driver is 581.57; nvidia-smi gave no CUDA version." vLLM then starts without the check of CUDA |
| Neither version | "nvidia-smi gave neither the driver's version nor its CUDA version." vLLM likewise starts without the check |
| Nothing, as without a GPU | No line of its own; vLLM says "Could not read the driver's CUDA version (…); starting vLLM anyway.", and the generators install their `cpu` builds |

On a pod with generators, the line also says [what libcuda says](#what-libcuda-says).

A refusal for the host's CUDA names the host's version and the one needed, and says that the host is at fault, so another attempt may land on a host that fits. The gateway's status marks it with `failureCode: host-cuda`, which `open-key` keeps on its start failure (`PodStartFailure.code`).

An Ollama pod whose model gets no byte of a GPU it fits fails its start the same way, as the host's fault: Ollama found no GPU it could use, and loaded the model in the host's memory. The message names the GPU as `nvidia-smi` describes it, or its error, and the status marks it with `failureCode: host-gpu` ([wholly on the GPU](../settings/ollama.md#wholly-on-the-gpu)).

A group's pod also asks for [the host's memory](#the-hosts-memory) its generators need.

The run's cost starts with the pod, since Runpod bills the image and model pulls. Salad bills only once the container runs, so on Salad the run's cost and its gateway's limit start then, once `open-key` reads that time ([spend](../budget/spend.md#the-months)). `open-key` waits up to 25 minutes for the gateway to report the model served, and ends and terminates a pod that does not. On Salad, the 25 minutes, and the 10 minutes for a machine, count again from each [move to another node](#a-slow-node). On Runpod, they count again from the creation of each pod that [replaced a slow one](#a-slow-runpod-host).

A gateway that reports its start failed, such as for a model that does not fit the GPU, fails the run at once, with its reason. The tasks that waited for the pod fail with it rather than create another.

- The creator's `open-key` ends the pod's document with the reason, then terminates the pod.
- A task that joined the pod reads the reason from the gateway, or, once the pod is gone, from the document ([plan to fail the tasks waiting for a failed pod](../plans/2026-10-22-fail-the-tasks-waiting-for-a-failed-pod.md)).

##### A Salad pod's phases

While it waits, `open-key` reads where a Salad pod's instance is on its way to running, from its state in [list instances](../web/salad/list-container-group-instances.md): `allocating`, `downloading`, `creating`, `running` or `stopping`. Runpod's states are logged the same way, in its own words ([a Runpod pod's states](#a-runpod-pods-states)).

| The run's log shows | When |
| --- | --- |
| "Pod … is downloading its image, 8 s after its creation."; likewise "is waiting for a machine", "is creating its container", "is running its container" and "is stopping its container" | At each change of state, timed from the group's creation to the instance's `update_time`, else to the read, but never before the last read that showed the state before it, since Salad's `update_time` may not move from `downloading` to `creating`. A pod first seen running logs nothing |
| "Pod … has pulled 42% of its image, 6 min 10 s after its creation." | While it downloads, from `pulling_progress`: at most once a minute, or sooner once it gained 10 points |

> [!NOTE]
> Salad's `pulling_progress` is a fraction from 0 to 1, though its docs call it a percentage: its API gave `0.24` on 2026-12-11, when its console had passed about 19%. The adapter (`instancePhase` in [`salad.ts`](../../src/inference/salad.ts)) gives `Pod.pullingProgress` as a percentage from 0 to 100, to a tenth of a point; the log and the messages say it in whole points.

A start that ends names the phase it ended in, with the image's progress while it downloads:

- "Pod … was not ready within 25 minutes: it was still downloading its image (63%)."; or "… creating its container", or "its container was running but did not serve yet".
- "Pod … is failed: it was last seen downloading its image (20%).", for a pod that failed, stopped or disappeared.
- "Pod … got no machine within 10 minutes.", unchanged: the run falls back ([no room](#no-room)).

After a move to another node, both deadlines name it: "… within 25 minutes of its last move to another node: …".

##### A Runpod pod's states

A Runpod pod's `status` ([get a pod](../web/runpod/get-a-pod.md)) maps onto the same phases, which `RUNPOD_PHASE_WORDS` in [`gpu.ts`](../../src/inference/gpu.ts) names in Runpod's words:

| Runpod's state | Phase | The run's log shows |
| --- | --- | --- |
| `PROVISIONING` | `allocating`, from the pod's creation | "Pod … is provisioning, 0 s after its creation." |
| `STARTING`, without `startedAt` | `downloading`: it pulls the image, then starts the container | "Pod … is starting (pulling its image and starting its container), 40 s after its creation." |
| `RUNNING`, or `STARTING` with `startedAt` | `running`, from `startedAt`, the container's start | "Pod … is running its container, 9 min after its creation." |

- A Runpod pod has its host once created: `PROVISIONING` is no wait for a machine, and the 10 minutes for one do not apply.
- Runpod gives no progress of the image's pull, and no state of its own for the container's creation.
- A start that ends names the state the same way: "… was not ready within 25 minutes: it was still starting (pulling its image and starting its container)."

> [!IMPORTANT]
> Runpod's state may say `RUNNING`, with `startedAt`, from the first read, 1 s after the creation, while the host still pulls the image (decision 32 of [the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)). The states are logged as Runpod gives them, but a Runpod pod's start ends at its gateway's first answer, not at `RUNNING` ([a slow Runpod host](#a-slow-runpod-host)).

##### A slow node

A Salad node often downloads over a home connection, and a slow one may never finish in time. Salad's advice is to reallocate a node that downloads for more than 2 minutes per GB of the image ([stuck downloading](../web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-stuck-downloading)). The pod's creator does so, as `SlowNodes` in [`gpu.ts`](../../src/inference/gpu.ts) decides:

| Image | Compressed size (linux/amd64) | Budget per node |
| --- | --- | --- |
| vLLM 0.32.0 | 9.21 GB | 18 min 25 s |
| Ollama 0.40.10 | 3.37 GB | 6 min 44 s |

1. **The budget:** a node that has downloaded the image for its whole budget moves to another.
2. **The pace:** after 5 minutes, a node moves sooner when its pace so far, the time it downloaded over the share of the image it pulled, would take more than twice the budget. No progress after 5 minutes counts as too slow. Without a progress from Salad, the budget alone judges.
3. **The deadlines:** the 25 minutes to serve and the 10 minutes to get a machine count again from each move. Salad bills nothing before the container runs.
4. **The last node:** a pod moves 3 times at most, so it tries 4 nodes. When the fourth is too slow too, the start ends as [no room](#no-room), and the run falls back to the next profile.

A node's download counts from when Codeman first sees it downloading, at the instance's `update_time`, and never before the move. The images' sizes sit beside their digests in [`images.ts`](../../src/inference/images.ts); an image the `pod-image` input chose has no known size, and its pod never moves. The move is `POST …/instances/{id}/reallocate` on the instance that downloads ([reallocate an instance](../web/salad/reallocate-container-group-instance.md)). A move Salad refuses is logged and tried again a minute later.

| The run's log shows | When |
| --- | --- |
| "Pod … moves to another node (2 of 4): it pulled 4% of its image in 5 min, a pace of 2 h 5 min for 9.2 GB, over twice the 18 min 25 s allowed." | A node too slow for its pace; "… : no progress, against the 18 min 25 s allowed for 9.2 GB." without progress |
| "Pod … moves to another node (2 of 4): it pulled 61% of its image in 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB." | A node that used its whole budget |
| "Pod … could not move to another node, and keeps downloading on this one: …" | Salad refused the move |
| "Pod … found no node that downloads its image fast enough: 4 nodes, the last at 12% after 5 min." | The start's end, as no room |

- **Phases:** each phase's length adds up over the nodes. A pod back to `allocating` left its node, which ends the phase it was in.
- **Other tasks:** only the pod's creator moves it. A task that joined the pod while it starts counts its own deadlines again when its reads show the pod back to `allocating`, 3 times at most.
- **The gateway's limits:** a Salad pod's `CODEMAN_START_BY` is 100 minutes after its creation, 4 times 25, the latest `open-key`'s deadline can reach. Its gateway must also serve within 25 minutes of its container's start (`CODEMAN_START_WITHIN_MINUTES`), when Salad begins billing, so a pod that `open-key` lost bills no longer than before ([self-termination](#self-termination)).
- **Billing:** a machine the instance only downloaded on is no move for the [cost](../budget/spend.md#the-months): Salad billed nothing there.

##### A slow Runpod host

A Runpod pod cannot move to another host, and its Community Cloud hosts are third parties' machines too (decisions 29 and 32 of [the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)). A pod whose gateway has not answered past the [budget](#a-slow-node) of its image, 2 minutes per GB from the pod's creation, is replaced, whatever Runpod's state says:

1. **The gateway's first answer:** the gateway's own JSON on `GET /health`, `ready` true or false, ends the start. Runpod's proxy answering for a container that does not listen yet, as a `502` page, is no answer. Until Runpod says `RUNNING`, Codeman does not ask the gateway, so a pod still `STARTING` has not answered either.
2. **The new pod:** the creator marks the pod's document as being created again, creates a new pod of the same spec, on the same profile and GPU type, and the document names it. The old one is then terminated.
3. **The budget:** it counts from the pod's creation, its pull and its container's start included. Without progress from Runpod, there is no pace to judge. A gateway that answered in time is never replaced, however long its engine then takes to serve: the 25 minutes judge that.
4. **The deadlines:** the 25 minutes to serve count from each new pod's creation, and so does the new pod's own `CODEMAN_START_BY`.
5. **The last pod:** a start tries 4 pods at most. When the fourth is too slow too, it is terminated, the start ends as [no room](#no-room), and the run falls back to the next profile.
6. **A creation that fails**, as for no room, is logged; the pod keeps starting, and the replacement is tried again a minute later.

Some hosts never start the download: every layer stays `Waiting` in the pod's system log for the whole budget (decision 33). Such a pod is replaced sooner, the same way:

1. **The read:** 2 minutes after the pod's creation, when its gateway has not answered, the creator reads the log once ([stream pod logs](../web/runpod/stream-pod-logs.md)): its last 5,000 lines, until the stream is idle for 2 seconds, or for 10 seconds at most.
2. **A stuck pull:** at least one layer is `Waiting`, and no line shows `Downloading`, `Verifying Checksum`, `Download complete`, `Extracting`, `Pull complete`, `Status:` or `start container`. `Already exists` is no progress: the host had that layer from another image.
3. **Anything else** leaves the budget to judge, as does a log that Runpod refuses, or that was cut by the time, its size or a broken connection, since a missing line may be the progress.
4. **The last pod** is not read: no other pod could replace it.

No line of the system log reaches the run's log.

| The run's log shows | When |
| --- | --- |
| "Pod …'s gateway answered, 1 min 20 s after its creation; it does not serve yet." | The gateway's first answer, before it serves; on any provider, in every waiting task's log |
| "Pod … is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB." | Before the new pod's creation, which "Created pod …" follows |
| "Terminated pod …: its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB; pod … replaces it; it cost about US$ 0.21." | The old pod's end, a warning |
| "Pod … is replaced by a new pod (2 of 4): its image had not started downloading after 2 min 5 s.", then "Terminated pod …: its image had not started downloading after 2 min 5 s; pod … replaces it; it cost about US$ 0.02." | A stuck pull |
| "Could not read whether pod …'s image is downloading; its gateway has 18 min 25 s from its creation to answer." | The system log could not be read, or not wholly |
| "Pod … could not be replaced, and keeps starting: …" | The new pod could not be created |
| "Pod … found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 18 min 30 s." | The start's end, as no room |
| "Pod … was replaced by pod …; waiting for it." | In the log of a task that joined the pod while it started |

- **Other tasks:** only the creator replaces the pod, from its own reads of the gateway and of the system log. A task that joined it asks the gateway too, and logs its first answer, but never replaces it: it follows the pod the document names once its own is gone, 3 times at most, its deadlines counted from the new pod's creation.
- **Billing:** Runpod bills each pod from its creation, the pull included. The run's cost counts from the pod that served; each pod given up is recorded in the ledger with its life, on a document of its own, as [untracked time](../budget/spend.md#untracked-time) that the organization's month counts.

#### No room

When the provider has no room for the pod now, `open-key` refuses the run as `profile-unavailable`, at no cost, rather than fail the task. Its next run serves it with the next profile that holds ([fallback](../settings/profiles.md#fallback)).

| Provider | No room is |
| --- | --- |
| `runpod-pod` | No cloud of `hosts` that offers the GPU has room in the catalog, or a creation answers `400`, Runpod's only sign of no capacity, which a request that breaks a rule also gives ([create a pod](../web/runpod/create-a-pod.md#errors)) |
| `runpod-pod`, vLLM or a group's pod | No host with the GPU and CUDA 13.0 or newer has room |
| `runpod-pod`, a start | None of 4 pods starts the image fast enough ([a slow Runpod host](#a-slow-runpod-host)) |
| `salad-pod` | No node downloads, creates or runs the group's instance within 10 minutes of its creation, or of its last move to another node ([list instances](../web/salad/list-container-group-instances.md)); or none of 4 nodes downloads the image fast enough ([a slow node](#a-slow-node)). Salad bills nothing meanwhile |

- The creator's `open-key` ends the pod's document with `reason` starting `unavailable: `, then terminates the pod, if it was created.
- The tasks that joined the pod read it there, and are refused the same way.
- For 15 minutes after such an end, `select` creates no other pod of the batch key: its live pods keep their free seats, and its other tasks go to the next profile.

#### Starting

The pod's command, the bootstrap ([`bootstrap.ts`](../../src/gateway/bootstrap.ts)), has two stages:

1. **The shell** downloads Node.js's tarball with the first of `curl`, `wget`, `python3` or `openssl s_client` the image has. It checks the SHA-256 with `sha256sum`, `openssl` or Python, and unpacks only `bin/node`.
2. **Node.js** downloads the gateway, following redirects, checks its SHA-256, and runs it.

A failed download, or a SHA-256 that differs, exits with a `[bootstrap]` message in the pod's log before anything downloaded runs. That pod never serves, so `open-key` ends it, as any other.

The command is one item per line of the script, within Salad's limits: at most 100 items of 1 to 1,000 characters, each on one line, and never `curl`, `wget` or `perl` right after `;`, `|` or `||`, which [Salad's security filters refuse](../web/salad/specifying-a-command.md#commands-security-filters-can-reject) with a bare 400. A command that breaks one fails before any pod (`commandProblems`).

The gateway then reports, in its status, the Node.js version it runs on and its own file's SHA-256 ([routes](self-hosted.md#routes)): what the bootstrap checked, which [the pod check](../development/e2e/suite.md#the-pod-check) compares with the pinned ones.

In the pod, the gateway starts the engine with the pod's settings, finds the largest context that fits the GPU, and reports that [fit](../glossary.md#fit) in its status. How it fits is in [context and the GPU](../settings/pod-engines.md#context-and-the-gpu), and in [Ollama's memory](../settings/ollama.md#memory) and [vLLM's](../settings/vllm.md#memory). Ollama then runs one short prompt before the pod says it is ready, so that the start, not the first request, pays for its first prompt ([the first prompt](../settings/ollama.md#the-first-prompt)).

`open-key` logs the fit and gives the agent its context length, and whether its model reads images ([images](../settings/pod-engines.md#images)). For a pod the task created after a search, it records the fit in the cache of fits. A start that fails is reported in the status for 2 minutes, then the pod terminates itself.

#### The pod's log

Everything the pod prints goes to its container's output, which the provider's console shows while it runs: the gateway's `[codeman]` lines, and the engine's and the generator servers' own, which the gateway passes on. The gateway also keeps the last of these lines in memory ([`log.ts`](../../src/gateway/log.ts)), and serves them on `GET /admin/log` to the [admin token](self-hosted.md#the-admin-token), as `/admin/status` ([decision 26 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)).

| Bound | Value |
| --- | --- |
| Lines | The last 5,000 |
| Size | 4 MiB in UTF-8; the oldest lines go first |
| A line | 8,192 characters, then ` [cut]`; the rest of a line still being written is skipped |
| A progress bar | Its last state: the text after its last carriage return |

Each line starts with its time, in ISO 8601. Before a line is kept, the gateway replaces with `[redacted]` each value it holds as a secret:

- `RUNPOD_API_KEY`, the pod-scoped key Runpod gives the pod;
- `CODEMAN_ADMIN_SHA256` and `CODEMAN_NONCE`, the admin token's hash and nonce;
- any variable of the pod's environment named as a key, a token, a password, a secret or credentials, such as `HF_TOKEN` or `RUNPOD_SECRET_*`;
- each run token's hash, from the run's start, and each token, admin or run, once it matched a request. A token that matched nothing is never learned, so a caller cannot hide the log's words.

Values under 8 characters are never replaced. The lines are replaced again when served, with every secret known then.

> [!NOTE]
> The gateway reads its own standard output and error: the bootstrap's `[bootstrap]` lines, printed before the gateway runs, are not kept. Lines that several processes write at once may interleave, as in the provider's console.

The [pod check](../development/e2e/suite.md#the-pods-logs) fetches it before each pod ends. Codeman's jobs do not read it.

### Generators on the pod

A [group's pod](#a-groups-pod) serves its generators beside its model, through its gateway ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), steps 7 and 9). The agent's tool reaches them through the gateway's [generator routes](self-hosted.md#generator-routes).

#### The third stage

After the bootstrap's two stages, the gateway prepares the generators ([`generators.ts`](../../src/gateway/generators.ts)) in the background, while it starts and serves the primary engine. It downloads a generator only once a run that may use it opens ([decision 5 of the plan for media stages in teams](../plans/2026-12-23-media-stages-in-teams-and-an-assets-stage.md#decisions)).

**At the gateway's start:**

1. **The variant:** `cu130`, torch 2.14.1 on the CUDA 13.0 runtime as vLLM's image (the CUDA 13.2 runtime crashed under Salad's WSL2, [decision 31 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)), when `nvidia-smi` runs, `cpu` when the pod has no `nvidia-smi`. A driver older than CUDA 13.0, by [what libcuda says](#what-libcuda-says) else by `nvidia-smi`, fails the generators, as the host's fault, rather than run them on the CPU unseen.
2. **The manifest**, from `CODEMAN_GENERATORS`, checked by its SHA-256. It must name each model, and a lock of the variant for each family.

The supervisor then takes jobs (`generators.state` is `ready`). Nothing else downloads yet.

**When a run opens:** `open-key` sends, in `POST /admin/run`, the kinds the run's tools may use on that pod (`generatorKinds`): the agent's tools its own group's pod serves, or a [tool's pod's](#a-tools-pod) kinds. The gateway prepares, once per pod, what those kinds' generators need and no run asked for yet:

| Part | What it downloads and installs |
| --- | --- |
| Python | Once per pod, at the first preparation: downloaded alone, checked, unpacked; then the server's code, from the gateway's own bundle, which the bootstrap checked. Without the image's `python3`, it reads [what libcuda says](#what-libcuda-says) then |
| A family | Its lock for the variant, beside the manifest at the same commit and checked by its SHA-256; its wheels, installed offline in its own virtual environment with `--no-index --no-deps --require-hashes --only-binary=:all:`, then deleted; its code; then its [GPU check](#the-generators-gpu-check) |
| A model | Its files; a generator's family's helpers come with it, as BiRefNet with TripoSR |

- **One preparation at a time,** in the order the runs asked. A run whose kinds are prepared, or preparing, starts none.
- **The disk,** before each preparation: its files' known sizes and 2 GB must fit in what is free. Each download checks its own size too.
- **The downloads:** 4 at once. Each is hashed as it is written, and kept only when its SHA-256 matches. A download that breaks on the way resumes: see [a download that breaks](#a-download-that-breaks).
- **A run without tools on the pod,** or from an older `open-key`, asks for nothing: its pod downloads nothing for it.
- **A job** whose generator is not prepared waits for it, in the queue, and asks for it when no run did. Its family's server checks it once it is prepared ([the supervisor](#the-supervisor)).

| Outcome | Then |
| --- | --- |
| Done | The generator's jobs run |
| A file whose SHA-256 differs | Refused at once and deleted, before anything downloaded runs; every generator fails |
| Python that cannot be downloaded or installed, or a driver older than CUDA 13.0 | Every generator fails |
| A disk too small for a preparation | Its families and models fail; a later run's may fit |
| A family's lock, wheel, code or install that fails, or its GPU check | That family fails; the others go on |
| A model's file that fails | That model fails; its family serves its other generators |

A download fails after 3 tries in a row that add no byte, or 20 tries in all. A part that failed stays failed on the pod.

> [!IMPORTANT]
> A failure fails generators alone. The gateway goes on serving the primary, and `/admin/status` says why:
>
> - **Every generator:** `generators.state` is `failed`, with `generators.failure`; new jobs get `503` `generators_failed`, and waiting jobs fail. For a host's driver older than CUDA 13.0, the status adds `generators.failureCode: host-cuda`, jobs get `503` `host_cuda`, and a waiting job fails with `error_code: host-cuda`: the tool tells the agent that the pod's host cannot run them, and to go on without it.
> - **A family or a model:** `generators.failedFamilies` or `generators.failedModels`, by name; its jobs get `503`, and its waiting jobs fail.
>
> `generators.preparation` gives the state of Python, of each family and of each model: `not requested`, `preparing`, `prepared` or `failed`, and the current `step`.

Python, pip and the generator servers run in a bare environment: `PATH`, `HOME`, the libraries' path and NVIDIA's variables. They never get the pod's own variables, such as Runpod's key.

##### A download that breaks

Home connections, as Salad's hosts have, break off multi-GB downloads from Hugging Face ([step 40 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps)). So a try that breaks keeps what it wrote (`download` in [`generators.ts`](../../src/gateway/generators.ts)):

1. **What is kept:** the partial file, and the SHA-256 of exactly its bytes. A chunk is counted and hashed only once written whole; a partial file whose size on disk differs from the count starts again.
2. **The next try** asks the rest with `Range: bytes=<n>-`. Node.js's `fetch` keeps the header across a redirect to another origin, as Hugging Face's `resolve` URLs make to its CDN.
3. **The answer:**

   | Answer | Then |
   | --- | --- |
   | `206` with a `Content-Range` that starts at `n` | The bytes are added to the partial file |
   | `200`, the whole file | The file starts again with it |
   | `206` with another or a malformed `Content-Range`, or `416` | The file starts again at the next try |

4. **The disk** must hold what is left, by the answer's `Content-Length`, and 2 GB.
5. **The end:** the SHA-256 is checked over the whole file, as for a download in one go.

- **Tries:** a download fails after 3 tries in a row that add no byte, or after 20 tries in all.
- **The wait** between tries is 5 seconds, times the tries in a row that added no byte when there are several, and at most 60 seconds.
- **The partial file** is deleted when the download fails, and at once on a refused file or a full disk.
- **The log** gives each failed try, with how far it got:

```text
Generators: downloading https://huggingface.co/…/diffusion_pytorch_model-00001-of-00005.safetensors failed at 1.2 of 2.3 GB (terminated); trying again from there.
Generators: downloading https://huggingface.co/…/model_index.json failed (fetch failed); trying again.
```

##### What libcuda says

On a GPU pod with generators, the gateway also asks the driver itself, without torch ([step 38 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps)): a Python process of its own, with `ctypes` only, loads `libcuda.so.1`, prints the paths of the `libcuda` its process mapped, then `cuDriverGetVersion`'s version, then `cuInit(0)`'s result (`LIBCUDA_PROBE_CODE` in [`generators.ts`](../../src/gateway/generators.ts)). It runs isolated, in the generators' bare environment, and is killed after 30 seconds; a crash, a hang or a library that does not load is reported, never the gateway's failure.

| The Python that runs it | When |
| --- | --- |
| The image's `python3`, as vLLM's image has | At the third stage's start, before the manifest downloads |
| Else the generators' own, as on Ollama's image | At the first preparation, once Python is downloaded and installed, alone, before the wheels and the models download |

- **The version check:** `libcuda`'s version, when it gives one, is the driver's for the generators, since the CUDA runtime sees it; else `nvidia-smi`'s. Older than 13.0, the generators fail as the host's fault (`host-cuda`), as for `nvidia-smi`'s.
- **The driver's line** waits for the image's reading, and adds it. The generators' own reading gets a line of its own, of the same form: "The host's driver is 581.57, for CUDA 13.0; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1)." or "nvidia-smi gave neither the driver's version nor its CUDA version; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1).". When both versions differ, it adds ", which the generators' version check takes"; when something failed, ", but cuInit returned CUDA_ERROR_NO_DEVICE (100)", or "libcuda gave no CUDA version: libcuda.so.1 could not be loaded: …".
- vLLM's check of CUDA reads `nvidia-smi` only, as before.

##### The generators' GPU check

Before a family's server may start, once its wheels are installed, the gateway runs its Python once, as it starts its server (`-X faulthandler -I`, the same bare environment and `HOME`), on a tiny CUDA operation: `torch.zeros(1, device="cuda")`, then `torch.cuda.synchronize()`. One family's check runs at a time, in its preparation. It runs beside the primary engine, which holds the GPU then; the allocation is a few bytes ([decision 28 of the plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)), then one block of 64 MiB, which tells whether PyTorch's [expandable segments](generator-server.md#the-gpus-memory) work on the host (decision 40). Its output goes to the pod's log; meanwhile, the family's jobs wait, at the step "checking the diffusers family's GPU".

| The check | Then |
| --- | --- |
| Passes | "Generators: the diffusers family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA GeForce RTX 3090 Ti. Its allocator grows one region per stream (expandable segments)." The family's server runs with them |
| Passes, but PyTorch does not support expandable segments there: the block got a fixed segment | The same, ending "PyTorch does not support expandable segments here: it runs without them." |
| Fails with expandable segments | "Generators: the diffusers family's GPU check failed with expandable segments; it runs again without them." The check runs again without them, and its result stands, as in the rows above and below |
| Exits with an error, dies by a signal, or runs past 120 s | The family serves no jobs, as one whose server stopped too often ([the supervisor](#the-supervisor)): "The diffusers generators serve no more jobs: its GPU check exited with SIGSEGV (nvidia-smi: driver 581.57, no CUDA version; libcuda: CUDA 13.0): Fatal Python error: Segmentation fault, most recent call first: …". Its jobs get `503`: "The diffusers generators failed: its GPU check …". The other families and the primary go on |

When a family's check fails, the gateway also logs, once per pod, what to compare it with (`gpuCheckContext` in [`host.ts`](../../src/gateway/host.ts)):

- **The engine's `libcuda`:** the paths of `libcuda` in the `/proc/<pid>/maps` of the primary engine's process and its descendants, such as vLLM's engine process: "Generators: the engine's processes mapped /usr/lib/wsl/lib/libcuda.so.1.", or "Generators: no engine process mapped libcuda.", as for an engine that has not loaded CUDA. At most 64 processes are read.
- **`nvidia-smi`:** its first 6 lines that are not a table's border, joined with " / " and cut to 400 characters: "Generators: nvidia-smi printed: Mon Dec 14 12:00:00 2026 / NVIDIA-SMI 581.57 Driver Version: 581.57 CUDA Version: 13.0 / …", or "Generators: nvidia-smi failed: …".

Neither reads a process's environment.

Whether a host whose check crashes is at fault waits for the diagnosis, so a failed check carries no marker of the host.

##### After a job's CUDA error

A GPU may fail during a job: an RTX 5090 failed a video's with `CUDA error: unspecified launch failure`, and vLLM lost it at the same time (decision 34 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)). So when a job fails with a CUDA error other than out of memory, on a `cu130` pod, the supervisor asks the GPU again (`recheckGeneratorsGpu` in [`generators.ts`](../../src/gateway/generators.ts)):

1. **The family's server stops:** CUDA serves nothing more to a process it failed, and the memory it holds could starve the check. The next job starts it again.
2. **`nvidia-smi` is read afresh,** for at most 30 seconds, and logged whatever the check gives: "Generators: after a job's CUDA error, nvidia-smi printed: …", or "… nvidia-smi failed: …".
3. **The family's GPU check** runs, in a new process, with its 120 seconds.

| The check | The job's error |
| --- | --- |
| Passes, or finds no GPU memory left, as beside another service | Its own, with no marker |
| Fails otherwise, or runs past its time | The host's fault, with `error_code: host-gpu`: "The host's GPU failed while `<model>` loaded or ran (AcceleratorError: CUDA error: unspecified launch failure), and still fails: a fault of this host, so another attempt may land on a working host. Asked again, its GPU check …". The job's own error goes to the pod's log, and the tool tells the agent to go on without it |

Out of memory (`OutOfMemoryError`, `CUDA out of memory`, `CUDA error: out of memory`) asks nothing: it is the job's. The job stays `running` meanwhile; its run's measure does not count the check.

#### The supervisor

The gateway's supervisor ([`supervisor.ts`](../../src/gateway/supervisor.ts)) runs the generators' jobs:

- **On demand:** a family's [generator server](generator-server.md) starts when it first gets a job, on a Unix socket that only the gateway's user can open. It loads each model at its first job.
- **Prepared first:** a job whose generator the [third stage](#the-third-stage) has not prepared is taken (`202`, with `preparing: true` in its state) and waits in the queue; it asks for its preparation when no run did. Once prepared, its family's server checks it, and it takes its place. The jobs behind it whose generators are prepared go first. The tool's call waits within its own time; when that runs out first, it tells the agent that the pod is still preparing the generator, and the preparation goes on.
- **Checked, then queued:** the family's server checks each job's parameters (`POST /validate`) before the job joins the queue, so a bad parameter never costs a swap.
- **One queue, one job at a time** on the pod, whatever its family, first come, first served (decision 36 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), step 48). When the services coexist, the primary goes on answering. PyTorch's cache in one family's process may grow into all the GPU's free memory, which a second family's job could not take back. `#next`, in the supervisor, is the only place that decides whether a job starts.
- **The next job starts** once the one before is over, however it ended: done, failed, cancelled or late, its server crashed or not started. A cancelled job goes on in its server until its pipeline's next step: when the services coexist, the next one waits for it, 60 seconds at most, then the server is stopped.
- **The host's memory checked** before each job goes to its server ([before every job](#before-every-job)).
- **Jobs wait** for the primary's first start, whose [fit](../glossary.md#fit) a generator would distort, and for their generator's preparation.
- **Outputs:** once a job succeeds, the gateway copies its output, checks its size and SHA-256 against the server's, deletes it from the server, and streams the copy to the caller.
- **Cancellation:** deleting a job, or the end or stop of its run, takes it from the queue, or cancels it on its server, and deletes its output.
- **A crash** fails the running job, with the server's last lines; after a dump of Python's `faulthandler`, as on `SIGSEGV`, with its first line and the crashed thread's last 4 calls instead, the dump kept whole in the pod's log. The next job starts the server again. A family whose server stops 3 times in 30 minutes serves no more jobs. A server killed for [the host's memory](#the-hosts-memory) says so instead.
- **A CUDA error** that a job reports, other than out of memory, makes it [ask the GPU again](#after-a-jobs-cuda-error), to tell the host's fault from the job's.

| Cap | Value |
| --- | --- |
| A job's request | 24 MiB, its images in base64 |
| An output | 64 MiB |
| A run's jobs queued or running | 4 |
| Jobs waiting on the pod | 16 |
| A run's finished jobs | 16, each kept for an hour |
| A job's time | Its `timeout`, the task's cap by default ([a job](generator-server.md#a-job)), plus 20 minutes for its swap and its model's load |

#### The host's memory

diffusers runs its pipelines with CPU offload: a model's weights stay in the host's memory, and each part goes to the GPU when it runs. A Community Cloud RTX 3090 killed the video's server 75 seconds into loading Wan2.2's 34 GB of files, where Secure Cloud L4s passed (decision 23 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), step 29). So a group's pod asks for a host with enough memory, and a server killed for lack of it says so.

**The need,** in GB (10^9 bytes), rounded up, is the sum of:

| Part | From |
| --- | --- |
| **The generators' files,** when the services swap: the largest generator's, with its family's helpers | The manifest's sizes, as [vLLM's sleep](#vllms-sleep) counts a generator's files |
| The same, when they coexist: each family's largest generator's files, with its helpers, summed | The same sizes. The families' servers stay up together, each with [one model at a time](generator-server.md#starting-and-stopping) |
| **The engine's part,** by engine and mode | The table below |
| **A margin** of 2 GiB | `HOST_MEMORY_MARGIN_BYTES`, the same as vLLM's sleep keeps: the generator server's Python, torch and buffers |

**The engine's part** (`engineHostMemory` in [`host-memory.ts`](../../src/inference/host-memory.ts), the only place that knows it):

| Engine | While a generator runs, when the services swap | Side by side |
| --- | --- | --- |
| vLLM that sleeps | Its processes, 4.5 GiB, its weights, and its image cache | Its processes and its image cache |
| vLLM with `CODEMAN_VLLM_SWAP` `restart` | Nothing: it is stopped | As above |
| Ollama | Nothing: `llama-server` exits with its model | `llama-server`'s earlier prompts, 8 GiB at most, and its process, 1 GiB |
| None | Nothing | Nothing |

- **vLLM's image cache:** 4 GiB, its default, for a model whose vision tower it serves, so not with `language-model-only`. It counts when the model's configuration cannot be read.
- **`llama-server`'s earlier prompts:** its [prompt cache](../web/llama-cpp/tools-server-server-task-cpp-at-b11803.md), which Ollama leaves at its default of 8,192 MiB.

> [!NOTE]
> vLLM's 4.5 GiB were measured once, with a 0.5B model. `llama-server`'s 1 GiB is an estimate that one measure supports: an Ollama pod with a 0.5B model and short prompts used 886 MiB before its first job, the gateway included, with its prompt cache nearly empty. `llama-server`'s context checkpoints are outside its 8 GiB, and nothing counts them (decision 39 of the plan): the [check before every job](#before-every-job) covers them.

What the manifest's five generators ask, beside a model of 1 GB:

| Engine | Swapping | Side by side |
| --- | --- | --- |
| vLLM | 43 GB; 47 with images; 37 with `restart` | 44 GB; 48 with images |
| Ollama | 37 GB | 49 GB |
| None | 37 GB | 39 GB |

`open-key` decides whether the services coexist first, then computes the need, and logs the need and its parts. It depends only on what the settings' hash already names, so the hash does not change.

> [!NOTE]
> A pod that coexists never falls back to swapping for the host's memory: when no host gives its need, `open-key` creates no pod, though one that swaps might fit.

A coexisting pod whose gateway [swaps instead](#side-by-side) asked for no room for vLLM's weights: vLLM then sleeps only when [the memory holds them](#vllms-sleep), and restarts otherwise.

| Provider | What `open-key` does |
| --- | --- |
| Runpod | The pod's creation sends `gpu.minRamPerGpu`, a placement filter: a host with at least that memory per GPU ([create a pod](../web/runpod/create-a-pod.md#the-hosts-memory)). Before it, `open-key` reads the GPU type's availability with `minRamPerGpu` and the CUDA floor, on each kind of host the pod may run on ([get a GPU type](../web/runpod/get-a-gpu-type.md)). Without room, the profile is unavailable ([no room](#no-room)), with a message that names the memory asked |
| Salad | The container asks for the need in whole GB of 1,024 MB, rounded up, when more than its default 32 GB, within the GPU class's `min_ram` and `max_ram`, or Salad's 60 GB without them ([create container group](../web/salad/create-container-group.md), [GPU classes](../web/salad/list-the-gpu-classes.md)). A class that cannot give it creates no pod, with a message that names both. Salad refused a figure of 36,240 MB with "Invalid RAM option" |

**When the host runs out anyway,** the kernel's OOM killer ends the server with `SIGKILL`. The gateway reads the cgroup's OOM kills (v2's `memory.events`, else v1's `memory.oom_control`, each its `oom_kill`) before each server starts and once it is killed:

| The count | The job's error |
| --- | --- |
| Rose, the limit below what the pod asked, or either unknown | The host's fault: "The host ran out of memory (its limit: N GiB) while `<model>` loaded or ran: a fault of this host, so another attempt may land on a host with more memory.", with `error_code: host-memory` |
| Rose, the limit at or above what the pod asked | Codeman's estimate's fault: "The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while `<model>` loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.", with `error_code: memory-estimate` |
| Did not rise, or cannot be read | The signal first, the model, and the server's last line rather than its last three, which loading fills with progress bars |

The limit is the cgroup's, else the host's `MemTotal`; what the pod asked is `CODEMAN_HOST_MEMORY_GB`, the need above (step 41 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)).

A family that the host's memory stopped 3 times answers new jobs with `503` `host_memory`, or `memory_estimate` for the estimate. The tool tells the agent that the host lacked memory, or that it ran out of what Codeman asked, and not to ask the same job again on this pod; only for the host does it add that another run may get a host with more memory.

##### Before every job

What a pod asks is an estimate, and a host may give less. So the supervisor checks the host's memory just before each job goes to its server, after the swap when there is one, whatever the engine and the mode (`#roomFor`, decision 39 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), step 51):

- **The need:** the generator's files, with its family's helpers, and the margin of 2 GiB; the margin alone when its server has that model loaded.
- **The room:** [the memory the pod may still use](#vllms-sleep).

When the room falls short, the supervisor frees memory in this order, and reads the room again after each step, until the job fits:

1. **Its family's server** stops, when it holds another model, which the job's load would unload anyway.
2. **The other families' idle servers** stop.
3. **The engine** goes out for this job, when the services coexist, as in a [swap](#swapping): the other tasks' completions wait, and it comes back after the job. The pod still runs its next jobs side by side.
4. **vLLM** stops, when it sleeps.

```mermaid
flowchart TD
  job["A job, about to go to its server"] --> room{"Does the host's memory hold it?"}
  room -- "yes, or the room cannot be read" --> run["The job runs"]
  room -- no --> left{"Anything left to free?"}
  left -- yes --> free["Free the next one"] --> room
  left -- no --> refuse["The job fails before its model loads"]
```

A job refused so fails with the figures and the `error_code` of a [server the kernel killed](#the-hosts-memory): "The host ran out of memory (its limit: N GiB) before `<model>` loaded: …" (`host-memory`), or, at or above what the pod asked, Codeman's estimate's fault (`memory-estimate`). It is no crash of its family, whose other jobs go on. The pod's log gives each decision with its figures.

#### Swapping

When the services swap (`CODEMAN_GENERATORS_SWAP` is `1`, or unset, or the engine could not start [beside the generators](#side-by-side)), the supervisor gives the GPU to the primary or to the generators, never both:

```mermaid
sequenceDiagram
  participant Q as Gateway's queue
  participant S as Supervisor
  participant P as Primary
  participant G as Generator server
  S->>Q: hold: completions wait
  Q-->>S: no completion at the engine
  S->>P: unload
  loop Each waiting job, oldest first
    S->>G: run the job, and copy its output
  end
  S->>G: stop the servers that ran a job
  S->>P: load again
  S->>Q: release: completions go on
```

- **Unloading:** Ollama with `keep_alive: 0`, until `/api/ps` no longer lists the model ([generate a response](../web/ollama/generate-a-response.md)); vLLM sleeps, or stops ([vLLM's sleep](#vllms-sleep)).
- **Loading again:** Ollama with `keep_alive: -1`, at the context it was fitted with; vLLM wakes up, or starts with the context it fitted, without a new fit.
- **Between families,** a family's server stops before another family's job runs: a process that ran a job holds GPU memory until it exits. A server that only checked jobs holds none, and stays up.

The supervisor measures each job and the last swap, for the live checks, in `/admin/status` (`generators.measured`): the primary's unload and load, the family's server's start, the model's load as the generator server reports it (`load_seconds`), the job's run, and the GPU's memory in use, read with `nvidia-smi` before the job, at each poll for its peak, and after each swap. It adds the job's peaks [as PyTorch counts them](generator-server.md#the-gpus-memory), in MiB (`gpu_allocated_peak_mib`, `gpu_reserved_peak_mib`), and:

- **What the family's process keeps on the GPU** once the job ended and its cache was released (`gpu_idle_mib`): the GPU's memory then, before any server stops or the primary loads, less what everything else had before the job, which is the memory before it less what that process held from its last job. A process that ran no job holds nothing. So the figure is the process's whole holding, its CUDA context included, whether its server was up before the job or not, and whether the job unloaded another model or not. After a failed job, whose model is unloaded, it is the process's without a model. None after a cancelled or late job, whose end is not seen, nor for that server's jobs after it.
- **The pod's host memory,** every process's, before the job and at its peak (`host_memory_before_mib`, `host_memory_peak_mib`), read with the GPU's at each poll: `anon` plus `shmem` of cgroup v2's `memory.stat`, else `total_rss` plus `total_shmem` of v1's, so without the files' cache. None when neither can be read.

- **The check of the host's memory** before the job: its need, the room, and what it took to make room (`host_memory_need_mib`, `host_memory_room_mib`, `host_memory_action`: [before every job](#before-every-job)).

A failed job is measured too, and one refused by that check. A job waits a second at most for the reading before it; no measure fails it. With vLLM, the swap's `way` is `sleep` or `restart`, and `reason` says why a restart replaced a sleep.

When the services coexist (`0`), jobs run beside the primary, one at a time, and the servers stay up ([side by side](#side-by-side)), each giving back PyTorch's cache after every job.

**Cost:** each job is a request of its run ([splitting](#splitting)). It is processed from when it takes its place, its swap included, to its end; its time in the queue costs nothing. Loading the primary again after the jobs is idle time.

#### Side by side

When `open-key` finds that the services coexist, the engine must leave what the generators need free: both engines would otherwise size their cache to the GPU (decision 21 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), step 26). `open-key` gives the pod [that need](#what-the-generators-need) in `CODEMAN_GENERATORS_PEAK_BYTES`, and the pod's hash and its key in the [cache of fits](../glossary.md#cache-of-fits) name it, so it never mixes with a pod of the same settings that swaps. A pod that swaps keeps its hash.

| Engine | Beside the generators | Why |
| --- | --- | --- |
| vLLM | Starts with `--kv-cache-memory-bytes`: the GPU's total memory, from `nvidia-smi`, × `gpu-memory-utilization`, less its weights (`CODEMAN_VLLM_WEIGHTS_BYTES`) and the generators' need | By default its K/V cache takes the whole budget, the GPU × 0.92 less what it measured. With `kv_cache_memory_bytes`, the cache gets that size and `gpu_memory_utilization` is ignored ([cache config](../web/vllm/vllm-config-cache-py-at-v0-32-0.md), [gpu_worker.py](../web/vllm/vllm-v1-worker-gpu-worker-py-at-v0-32-0.md)) |
| Ollama | Starts with `OLLAMA_GPU_OVERHEAD` raised by the generators' need, which its fit's estimate counts too | Ollama takes only its model and its context's cache, but the [computed context](../settings/ollama.md#the-computed-context) is the largest the GPU holds. The overhead is memory Ollama keeps free of each GPU ([envconfig](../web/ollama/envconfig-config-go-at-v0-40-10.md)) |

**The generators keep to their part too.** PyTorch's cache grows into whatever the GPU has free, such as the 8% that vLLM leaves unused and may need while it answers. So each family's server starts with a [cap](generator-server.md#the-gpus-memory) on what PyTorch may reserve (decision 37, step 50): the generators' need, less what the other families hold while idle and 768 MiB that a process holds outside PyTorch (`generatorCaps`). A job that needs more fails alone, with an error that says so. There is no cap when the services swap, nor on a pod of generators only.

`open-key` decides with the same arithmetic, from the catalog's memory, so it never asks a pod to coexist where its estimate shows the floor short. The gateway decides again with what it reads, and swaps instead, saying why in the pod's log:

- **Before the engine starts:** the GPU's memory, vLLM's weights or the generators' need are unknown, or nothing is left for vLLM's cache.
- **After its fit:** the engine's fit fails beside the generators, such as a cache that holds the requests only below the [floor](../settings/pod-engines.md#context-and-the-gpu). The engine then starts again on its whole budget, as on a pod that swaps, vLLM with sleep mode.

The supervisor then swaps, and `/admin/status` says so (`generators.swaps`). Such a pod keeps the capacity `open-key` gave it: its tasks' completions wait while a generator has the GPU.

##### What the generators need

One job runs at a time, and each family's process holds [one model at a time](generator-server.md#starting-and-stopping). So for each family, Codeman adds its largest peak to the largest idle memory of every other family; the generators' need on the GPU is the largest of these sums (`generatorsNeed` in [`generators.ts`](../../src/inference/generators.ts)):

| Figure | Table | When it is not known |
| --- | --- | --- |
| A generator's peak | `GENERATOR_PEAKS` | The services swap |
| What it holds while idle | `GENERATOR_IDLE` | Its family counts at its largest peak |

The figures, measured on 2026-12-17 at the generator server's defaults, with a margin of 10% or 1 GiB, the larger:

| Kind | Peak | Idle |
| --- | --- | --- |
| Image | 9,735 MiB | 1,757 MiB |
| Video | 26,716 MiB | 2,129 MiB |
| Speech | 6,943 MiB | 7,057 MiB |
| Music | 9,792 MiB | 2,313 MiB |
| 3D | 4,750 MiB | 3,957 MiB |

For example, the five together need 30,673 MiB: the video's peak, and the 3D model's idle memory, the only one of another family. Without the video, 13,749 MiB.

#### vLLM's sleep

On a group's pod whose services swap, vLLM starts with `--enable-sleep-mode` and `VLLM_SERVER_DEV_MODE=1` ([sleep mode](../web/vllm/sleep-mode.md); decision 6 of the plan for generators, step 19). Its development routes stay on the pod's loopback: the gateway forwards none of them. Before each swap, the gateway chooses:

| When | vLLM |
| --- | --- |
| Its weights, the generator's files and a margin of 2 GiB fit the memory the pod may still use | Sleeps at level 1 (`POST /sleep?level=1`), its weights in the host's memory, and wakes up after the jobs (`POST /wake_up`) |
| They do not fit, or the weights or the memory are unknown | Stops, and starts again after the jobs. The pod's log says why, with the numbers |
| `CODEMAN_VLLM_SWAP` is `restart` | Stops, and starts again after the jobs |

- **The memory the pod may still use:** the lesser of `/proc/meminfo`'s `MemAvailable` and, when its cgroup (v2 or v1) has a limit, that limit less the cgroup's use without its files' cache, active or not, which the kernel takes back before it kills a process. vLLM's own processes are in use already when the gateway reads it, so they are not added to the sum.
- **vLLM's weights:** `CODEMAN_VLLM_WEIGHTS_BYTES`, the model's and its draft model's safetensors.
- **The generator's files:** the largest generator waiting when the swap starts, with its family's helpers, from the manifest's sizes. A larger one that comes before vLLM wakes makes the gateway check again, without the weights it holds already, and stop vLLM when it does not fit.
- **The margin** (`HOST_MEMORY_MARGIN_BYTES`): the generator server's Python, torch and buffers, which the files do not count. The [host memory](#the-hosts-memory) a group's pod asks for counts the same.

| What fails | Then |
| --- | --- |
| `/sleep` | vLLM stops, and starts again after the jobs |
| `/wake_up`, or `/health` after it | vLLM stops, and starts again with its fitted context |
| vLLM exits while asleep | It starts again with its fitted context |

### Closing a run

`close-key`:

1. **Ends the run on the gateway** and reads its usage, with `/admin/end`. It tries 3 times, 5 seconds apart, since calling `/admin/end` again returns the same usage.
2. **Costs the run** (below).
3. **Leaves the pod**: it turns its run lease into a keep lease, or drops it ([leases](#leases)). It terminates the pod when no unexpired lease remains.

| The gateway | The run's cost |
| --- | --- |
| Answered | Its part of the pod since the run started, at the pod's billed rate: its inference, idle and start time ([splitting](#splitting)), which `close-key` logs and records. Alone on the pod, it is the pod's whole time |
| Never answered, or did not know the run, as after a restart, which `close-key` warns of | The pod's time since the run started, capped at its limit, which its share never passes. `close-key` warns that the cost is an estimate ([choice 4 of the plan for keeping a spent pod for its close](../plans/2026-10-15-keep-a-spent-pod-for-its-close.md)) |

What the task counts for the pod, beyond its runs, is in [spend](../budget/spend.md#self-hosted-runs).

### Signs of life

A gateway sees only its agents' requests, so it cannot tell a busy agent, such as one running a long test suite, from a job that is gone. The agent job tells it ([plan to stop pods nobody uses sooner](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)):

1. `open-key` opens each pod run with `alive: true` ([routes](self-hosted.md#routes)): the agent's and each of its [tools' pods'](#a-tools-pod).
2. Codeman's `agent` step reads each of those runs' `GET /run` every minute, from its first moment to its end: sessions, hooks and wrap-up included. A team's agent step does it for each of its agents' runs. The [watch's](../runs/agent.md#the-watch) reads count too.
3. The gateway records each read as the run's sign of life. A sign is not the agent's activity: it moves neither the run's nor the pod's last activity.
4. A run that signed, then gave no sign for 5 minutes, is stopped: `503` `run_stopped`, as a spent run's `402`.
5. Until its first sign, a run has the 30 minutes without a request, as any run: its job's own steps before Codeman's (a runner's queue, the checkouts, the repository's `setup` action) and `open-key`'s wait for its tools' pods give no sign. So does the run of an `open-key` that died before it gave the run on ([decision 7 of the plan](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)).

> [!NOTE]
> A read that fails is logged once, and tried again at the next sign. A gateway from before `GET /run` is not read again; it never asked for signs.

A run whose client sent no `alive`, as an older one, keeps the 30 minutes without a request.

### Self-termination

A pod terminates itself, each provider its own way:

| Provider | How |
| --- | --- |
| `runpod-pod` | It asks Runpod to, with the pod-scoped key Runpod gives it, and stops its container either way |
| `salad-pod` | Its gateway exits, which stops the container, and Salad's billing with it. Salad gives no key that a pod could hold safely, and its group never restarts the container. The group stays until a key job deletes it: the job that ends the pod, or the next `open-key`'s sweep. That job reads the instance's stop first, where the pod's life ends |

| When | Why |
| --- | --- |
| Its model is not served within 25 minutes of its creation, 100 on Salad, whose pod may move to another node 3 times ([a slow node](#a-slow-node)); and at once when its container restarts after that. A Runpod pod that replaced a slow one counts from its own creation | The start took too long |
| On Salad, also: its model is not served within 25 minutes of its container's start | The start took too long. Salad bills from the container's start, so a pod `open-key` lost bills 25 minutes at most |
| 2 minutes after its start failed | The key jobs that wait for it have read why |
| 15 minutes without a run being served | No run came to use it |
| 15 minutes after the gateway stopped its last run | No key job ended the stopped runs in time |
| 5 minutes after the gateway stopped its last run, when it stopped every run for its job's silence and no task keeps the pod | Their jobs are likely gone, though a `close-key` may still come |

The gateway stops a run that spent its budget, or lost its job: 5 minutes after its last [sign of life](#signs-of-life), or 30 minutes without a request before its first sign or when its client asked for no signs. It stops each alone or with every other run on the pod. From then on, the run takes none of the pod's time.

A pod left without a run that way waits the same 15 minutes, counted from the last stop; 5 minutes when every run was stopped for its job's silence, one still waits for its `close-key`, and no task keeps the pod ([decision 4 of the plan to stop pods nobody uses sooner](../plans/2026-12-12-stop-pods-nobody-uses-sooner.md)). It waits for the key jobs to end its runs and read their usage, and then for the next runs of the tasks that keep it. When a `close-key` or `release-pod` leaves no lease on it, that job terminates it at once ([the plan for keeping a spent pod for its close](../plans/2026-10-15-keep-a-spent-pod-for-its-close.md)). Pods on older images behave otherwise ([upgrading](../installation/upgrading.md#a-spent-pod-waits-for-its-close)).
