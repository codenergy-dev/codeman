# Self-hosted inference

With `provider: runpod-pod`, `runpod-serverless` or `salad-pod` ([providers](../settings/providers.md)), a task's agents use a model that Codeman serves on GPUs rented from Runpod or Salad, instead of OpenRouter. Both charge per second of GPU, whether or not the agent is generating, so a run's cost is time, not tokens.

The choice was made in the [self-hosted inference plan](../plans/2026-10-02-self-hosted-inference.md), which records its decisions. Salad, and the `hosts` that let pods run on third parties' machines, came with the [plan for Salad pods](../plans/2026-10-29-add-salad-pods.md).

## At a glance

| Provider | GPU | [Engine](../glossary.md#engine) | Billed | Start |
| --- | --- | --- | --- | --- |
| `runpod-pod` | A [pod](../glossary.md#pod) Codeman creates, with the task's `gpu`, on Secure Cloud unless `hosts` allows Community Cloud | Ollama or vLLM (`engine`), each from its official image | Every second the pod exists, from its creation | Minutes (more for vLLM), unless the task's pod was kept |
| `runpod-serverless` | The workers of an endpoint a maintainer created ([installation](../installation/runpod.md)) | Runpod's vLLM worker | Every second a worker runs, its model's load and idle timeout included | Minutes, while vLLM prepares the model, unless a worker is still up; a run with no worker for 25 minutes fails |
| `salad-pod` | A pod Codeman creates, a container group of one replica on the task's GPU class, on Community hosts: consumer PCs ([installation](../installation/salad.md)) | Ollama or vLLM, as on Runpod | Every second the container runs, at the price of its GPU class and priority; the image's download is free | Minutes, more on a slow home connection, unless the task's pod was kept |

## Choosing

No test of Codeman's has run on Salad yet: what follows compares Runpod's providers with OpenRouter. Salad's GPUs cost less than Runpod's, but run on machines third parties own, and below `high` priority may be taken by other workloads ([priority](../settings/providers.md#priority)).

What Codeman's tests on Runpod showed (step 8 of the plan):

| | OpenRouter | A pod | Serverless |
| --- | --- | --- | --- |
| Bills | Tokens only | The pod's whole life, used or not | Each worker's start (minutes, compilation included), its requests, and the idle timeout after its last one, at the flex price |
| Not billed | Starts, and the time the agent spends running tools | Tokens: long contexts and many requests cost the same | Nothing while no worker runs |
| Sharing | None needed | The [pool](../glossary.md#pool-of-organizations)'s tasks on the same [pod settings](../glossary.md#pod-settings) share one pod, at once or one after another, and split its cost by the second ([shared pods](pods.md#shared-pods)) | Each run counts the worker time it used; time it shared with other runs, of any of the pool's repositories, is split among them ([Serverless](serverless.md)) |
| Pays off when | One task at a time: it gives the most for the money and time, with the strongest models | A smaller model does the work and runs follow each other, since a pod is kept between runs | Its worker stays busy, so that starts and idle time are shared, such as one endpoint serving several repositories at once; never for a single task |

On a pod, sharing helps in two ways: one task's tool runs leave the GPU to another's requests, and one repository's next run finds the pod another kept. A Serverless worker also takes several requests at once.

The pod's engine changes the start and the sharing:

- **Ollama** starts sooner, but serves some model families one request at a time.
- **vLLM** (`engine: vllm`) starts later, but serves the tasks that share the pod at once, whatever the model. It decoded twice as fast on Serverless for the test model ([vLLM settings](../settings/vllm.md)).

> [!NOTE]
> Serverless cost the most in the tests, though it was twice as fast on its GPUs: US$ 1.96 for three runs of a task, against US$ 1.90 for a four-run task on a pod.

[Profiles](../settings/profiles.md) combine the providers in one task, such as OpenRouter for planning and a pod for the routed stages, whose runs follow each other.

## How it works

### Layers

```mermaid
flowchart LR
  keys["Key jobs"] --> provider["InferenceProvider"]
  provider --> openrouter["OpenRouter"]
  provider --> selfhosted["Pods and Serverless<br/>selfhosted.ts"]
  selfhosted --> gpu["GpuProvider<br/>runpod.ts, salad.ts"]
  selfhosted --> gateway["Gateway"]
  gateway --> engine["InferenceEngine<br/>Ollama, vLLM"]
```

| Interface | Covers | Implementations |
| --- | --- | --- |
| `InferenceProvider` ([`src/inference/provider.ts`](../../src/inference/provider.ts)) | What the [key jobs](../glossary.md#key-jobs) use: opening a run with a limit (a handle, a credential, an API) and closing it (its usage, and what the task's other runs and pods cost, when the provider can tell). | OpenRouter; pods and Serverless ([`selfhosted.ts`](../../src/inference/selfhosted.ts)) |
| `GpuProvider` ([`gpu.ts`](../../src/inference/gpu.ts)) | Pods (price, create, get, list, terminate, URL, billing when the provider has it) and Serverless endpoints (settings, price, job queue URL), and the account's billing by the hour when it has one. | Runpod's REST API v2 ([`runpod.ts`](../../src/inference/runpod.ts)); Salad's Container Engine, pods only and without billing ([`salad.ts`](../../src/inference/salad.ts)) |
| `InferenceEngine` ([`engine.ts`](../../src/inference/engine.ts)) | Model names and usage from responses. | Ollama, vLLM |
| Gateway ([`src/gateway/`](../../src/gateway/)) | In front of the engine: the runs' tokens, forwarding, a record per request, each run's budget limit and share of a pod, and usage in OpenRouter's terms. | One program, in the pod or in the agent job |

### The gateway

The [gateway](../glossary.md#gateway) serves several [gateway runs](../glossary.md#gateway-run) at once, one per task. A pod's gateway serves the tasks that share the pod, named by their [seats](../glossary.md#seat) ([shared pods](pods.md#shared-pods)). A Serverless agent job's gateway serves its one run.

#### Runs and tokens

- Each run's [run token](../glossary.md#run-token) is random, and reaches its agent encrypted, like an OpenRouter key.
- The gateway keeps only the token's hash. A token opens only its own run, with its own records and limit.
- A task's new run replaces its last one. A run that names no task, as Serverless runs, replaces every run.
- Ending a run revokes its token and leaves the others.

#### Routes

- Only `POST /v1/chat/completions`, `POST /v1/completions` and `GET /v1/models` reach the engine.
- Streamed requests ask the engine for usage in their last chunk.
- `GET /run` takes a run's token, and reports what its run spent of its limit, in USD, and whether the gateway refuses the run's requests for its budget: `{ cost, limit, spent }`. It is how the agent job [watches](../runs/agent.md#the-watch) a run, and signs its life ([signs of life](pods.md#signs-of-life)). It counts as no request of the agent, and reaches no engine. An ended run's token gets `401`, and a gateway from before it `404`.
- `GET /usage` and the `/admin/` routes take an admin token ([the admin token](#the-admin-token)). The `/admin/` routes start, end and release runs, and report the gateway's state, with its API `version`: 2 serves several runs.
- `POST /admin/run` takes the run's token hash, limit, start and price, and optionally its task, agent and group. With `alive: true`, the run's job signs its life with `GET /run`, and the gateway stops the run 5 minutes after its last sign; before its first sign, and without the field, as from older clients, after 30 minutes without a request ([signs of life](pods.md#signs-of-life)). Older gateways ignore the field.
- `POST /admin/run` also takes, optionally, `generatorKinds`: the kinds of the generators the run's tools may use on the pod, such as `["image", "3d"]`. A group's pod prepares those generators once, in the background ([the third stage](pods.md#the-third-stage)); without it, the run asks for none. Older gateways ignore it, and prepare every generator at their start.
- A pod's gateway also reports, in `/admin/status`, the Node.js it runs on (`node`, such as `v24.22.1`) and the SHA-256 of its own file (`gatewaySha256`), hashed once at its start. They show what the pod's [bootstrap](pods.md#starting) checked. Codeman's jobs do not read them, so gateways without them work as before.
- A pod's gateway serves its [log](pods.md#the-pods-log) on `GET /admin/log`, as `text/plain`: the last lines the gateway, the engine and the generator servers printed, each secret it holds replaced. Outside a pod, the route answers `404`.
- A group's pod's gateway reports its generators in `/admin/status` too (`generators`): the [third stage's](pods.md#the-third-stage) step or failure, where each part of its preparation stands (`preparation`), the families and models that failed (`failedFamilies`, `failedModels`), whether the services swap and who has the GPU, the models, the jobs queued and running, and the [measures](pods.md#swapping) of the last jobs and swap.

#### Generator routes

On a [group's pod](pods.md#a-groups-pod) or a [tool's pod](pods.md#a-tools-pod), the gateway also serves its generators' jobs, under the run's token, as a run's other requests ([the supervisor](pods.md#the-supervisor)). A gateway without generators answers them `404`.

A pod of generators only (`CODEMAN_ENGINE=none`) starts no engine: its gateway is ready once its manifest is read, and fails as a failed start when that fails. Its runs' kinds prepare its generators, as on any group's pod. Its completion routes reach no model.

| Route | Answer |
| --- | --- |
| `GET /generators` | `200`: `state` (`preparing`, with its `step`, while the manifest downloads; `ready`; or `failed`, with its `failure`), `swaps`, and the `models` served, each with its `kind` |
| `POST /generators/jobs` | `202` and the job, with `Location: /generators/jobs/<id>`. The body is the [generator server's](generator-server.md#a-job): `model`, `task` and its parameters. A job whose generator is not prepared yet is taken with `preparing: true`, and checked once prepared. `400` or `404` when the server refuses it, `413` above 24 MiB, `429` beyond the [caps](pods.md#the-supervisor), `503` `generators_preparing` while the manifest downloads, `generators_failed` for every generator, its family or its model, `host_cuda` when the host's driver is too old for them, `host_memory` when the host's memory killed the model's family's server 3 times, or `memory_estimate` when it did at or above the memory the pod asked for ([the host's memory](pods.md#the-hosts-memory)) |
| `GET /generators/jobs/<id>` | `200` and the job: `state` (`queued`, `running`, `succeeded`, `failed` or `cancelled`), `progress`, `error`, with `error_code: host-memory` when the host ran out of memory, `memory-estimate` when it did at or above the memory the pod asked for, `host-gpu` when the [host's GPU failed](pods.md#after-a-jobs-cuda-error), or `host-cuda` when its preparation found the host's driver too old; `preparing: true` while its generator is prepared; and its `output`'s media type, size, SHA-256 and metadata |
| `GET /generators/jobs/<id>/output` | `200` and the file, streamed, with its media type; `409` before the job succeeds |
| `DELETE /generators/jobs/<id>` | `200`: cancels the job if it has not ended, and deletes it and its output |

- A job is submitted, then polled: each answer comes at once, within the 100 seconds of [the provider's proxy](#through-runpods-proxy).
- A token sees only its own run's jobs: another's are `404`. Its run's end or stop deletes them.
- Each job counts as a request of its run ([splitting](pods.md#splitting)), and its routes as the agent's activity. A spent run gets `402`, as its completions do.

#### The queue

A pod's gateway forwards at most the engine's [parallel requests](../settings/pod-engines.md#parallel-requests) at once, and holds the rest in its own queue ([plan to count a pod's cost by its requests](../plans/2026-12-04-count-a-pods-cost-by-its-requests.md), decision 1). So a request's processing starts when the gateway forwards it, which [the split](pods.md#splitting) charges, and its wait is measured apart.

- **Its width** is the parallel requests the [fit](../glossary.md#fit) served: `num-parallel`, the derived one included, or 1 for the families Ollama serves one request at a time ([Ollama's parallel requests](../settings/ollama.md#parallel-requests)); vLLM's `max-num-seqs`.
- **One queue per pod**, first come, first served, across its runs and tasks.
- **Only completions wait.** `GET /v1/models` is forwarded at once.
- **A streamed request** gets its answer's headers at once, and SSE comments while it waits ([through the provider's proxy](#through-runpods-proxy)).
- **A request leaves the queue** when its agent stops waiting, or its run stops or ends: it never reaches the engine, and gets its run's answer ([the budget cut-off](#the-budget-cut-off)).
- **The engine's own waits stay unseen.** vLLM may still hold a request when its K/V cache is full ([preemption](../web/vllm/optimization-and-tuning.md)); that time counts as processing.
- **Held for the generators:** on a group's pod whose services swap, completions wait while the generators have the GPU ([swapping](pods.md#swapping)).
- **Serverless** has no queue in its gateway: Runpod's job queue holds its requests ([Serverless](serverless.md)).

`/admin/status` reports the queue's width and length, as `parallel` and `queued`.

#### Usage

The gateway records each request's input and output tokens, as the engine reports them (cached prompt tokens are input), when it arrived, when it was forwarded, when its response began, and when it ended. It reports a run's usage like OpenRouter's:

- tokens and requests;
- the context length: the largest request's input tokens;
- the mean completion tokens per second over streamed requests, from the first token to the end. A plain response arrives whole, so it says nothing of speed;
- on a pod, its inference, idle and start costs, which add up to its cost, and how long its requests were processed and waited, each summed over them (`podTime`).

#### The budget cut-off

The gateway stops serving a run, with `402`, once the run's cost reaches its limit:

| Provider | The run's cost |
| --- | --- |
| Pod | Its part of the pod's time since it started, at the pod's price: its inference, idle and start time together ([splitting](pods.md#splitting)). A second costs a run at most the pod's price, so its deadline as if alone is the earliest it can be. On Salad, a run that created the pod or waited for its start starts when Salad began billing the pod ([spend](../budget/spend.md#the-months)) |
| Serverless | The estimated time a worker was billed for the run ([Serverless](serverless.md)) |

A pod's gateway then stops the run within 15 seconds. It takes no more of the pod's time, whether or not other runs go on ([pods](pods.md)).

| A run's requests | Answer |
| --- | --- |
| Once its budget is spent, before and after its stop, the one in flight included | `402` `budget_exceeded`, which agents do not retry |
| Once the gateway stopped it for its job's silence ([signs of life](pods.md#signs-of-life)), for 30 minutes without a request, or for no worker ([Serverless](serverless.md#when-a-run-has-no-worker-or-no-report)) | `503` `run_stopped` |
| Once its key job ended it, or its task's next run replaced it | `401`: its token is revoked |

#### The admin token

The admin token is an HMAC of the GPU account key and a nonce in the pod's environment, which also holds the token's hash. Only the jobs with the account key manage pods, and no token is stored anywhere.

<a id="through-runpods-proxy"></a>

#### Through the provider's proxy

- A pod's gateway is public, through Runpod's proxy or Salad's Container Gateway. Each drops a request that gets no response within 100 seconds ([load balancing options](../web/salad/load-balancing-options.md)).
- The gateway listens on IPv6 too, which Salad's Container Gateway reaches pods on.
- So the gateway answers a streamed request at once, and sends SSE comments while the engine is silent.
- Ollama and vLLM listen only on the pod's loopback.
