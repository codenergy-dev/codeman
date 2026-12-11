# Pod engines

A [pod](../glossary.md#pod) serves its model with an [engine](../glossary.md#engine), Ollama or vLLM, chosen with `engine`. This page holds what both engines share; [Ollama settings](ollama.md) and [vLLM settings](vllm.md) hold each engine's keys and how it fits the GPU.

## Choosing an engine

| | Ollama (`engine: ollama`, the default) | vLLM (`engine: vllm`) |
| --- | --- | --- |
| `model` | An Ollama name, such as `qwen3-coder:30b` | A Hugging Face ID of a public model, not gated, with safetensors weights, such as `unsloth/Qwen3.8-27B-NVFP4` |
| Block | `ollama:`, optional | `vllm:`, required for its `tool-call-parser` |
| Engine version | Ollama 0.40.10 | vLLM 0.32.0 |
| Parallel requests | `num-parallel`; some model families are served one request at a time | `max-num-seqs`; every family is batched |
| Context key | `context-length` | `max-model-len` |
| Host | Any CUDA version; 13.0 or newer with a [group's](profiles.md#groups) generators | CUDA 13.0 or newer |
| Checks before the pod is created | The pod image and the [release policy](../security/release-policy.md) | The pod image, the release policy, a host with CUDA 13.0 or newer with room, and the model on Hugging Face |
| Container disk | 80 GB | The model's weights with a quarter more, plus 40 GB; 80 GB at least |
| Start of a new pod | 2 to 4 minutes | About 6 to 9 minutes for a 27B model, and 2 to 3 more for each restart of the fit |
| Image | The official `ollama/ollama`, or the `pod-image` input's | The official `vllm/vllm-openai`, always the pinned one |

Choose vLLM when several tasks share a pod and the model belongs to a family that Ollama serves one request at a time ([Ollama's parallel requests](ollama.md#parallel-requests)). Choose Ollama for faster starts and any host. [Self-hosted inference](../inference/self-hosted.md#choosing) compares pods with OpenRouter and Serverless.

A [group's pod](../inference/pods.md#a-groups-pod) also serves [generators](../glossary.md#generator) beside the engine's model, with Codeman's [generator server](../inference/generator-server.md), not the engine. Its disk grows by their files and 16 GB per family, and they are ready some minutes after the model ([generators on pods](providers.md#generators-on-pods)).

## The block

The engine's block, `ollama:` or `vllm:`, tunes the engine. Each key becomes one of the engine's environment variables or arguments.

```yaml
provider: runpod-pod
model: qwen3-coder:30b
gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"
ollama:
  num-parallel: 4
```

- **Where.** The block goes at the top level or in a [profile](profiles.md), on indented lines.
- **No braces.** `ollama: { num-parallel: 4 }` is outside the settings' YAML subset. Its error says: "the value of `ollama` is in braces, which Codeman does not read: write each `name: value` on its own line, indented under `ollama:`."
- **A block, not a value.** `ollama: 4` stops the run: "`ollama` must be a block of Ollama's settings, one `name: value` per line, indented under it, such as `num-parallel: 4`." The `vllm` block has the same message, with `tool-call-parser: qwen3_xml` as its example.
- **Layers.** Each key is inherited like a provider setting: a [layer](../glossary.md#layer) or profile on the same provider and engine keeps the keys it inherits, and replaces those it sets. So an organization's `num-parallel` and a profile's `context-length` both apply.
- **Another provider or engine.** A layer or profile that names another provider drops the block. One that names another engine drops the other engine's block ([provider settings across layers](provider-settings-across-layers.md)).
- **Not from a task.** No `/codeman set` or workflow input sets the block's keys.
- **Pod settings.** The block, with its derived values, is part of the [pod settings](../glossary.md#pod-settings). Tasks with different engine settings never share a pod ([pods](../inference/pods.md)).

## Parallel requests

The [parallel requests](../glossary.md#parallel-requests) are how many requests the engine serves at once: `num-parallel` for Ollama, `max-num-seqs` for vLLM. Without the key, Codeman sets the most tasks the pod's profile serves in a run, so the tasks that share the pod do not wait for each other's requests.

| The profile has | Parallel requests |
| --- | --- |
| `tasks: N` | N |
| `max-tasks: M`, with or without `min-tasks` | M |
| `min-tasks` alone, or no count | The run's cap |
| No profile applies | The run's cap |

The run's cap is the largest `tasks` or `max-tasks` of the profiles, or 10 when a profile has `min-tasks` alone. It is 1 when no profile has a count ([how many tasks a run takes](profiles.md#how-many-tasks-a-run-takes)).

```mermaid
flowchart TD
  A{"The block sets num-parallel<br/>or max-num-seqs?"} -- yes --> V(["That value"])
  A -- no --> I{"An Ollama image listed in<br/>IMAGES_WITHOUT_OLLAMA_SETTINGS?"}
  I -- yes --> O(["None derived: Ollama's default, 1"])
  I -- no --> P{"A profile applies?"}
  P -- no --> CAP(["The run's cap"])
  P -- yes --> T{"It has tasks?"}
  T -- yes --> N(["Its tasks"])
  T -- no --> M{"It has max-tasks?"}
  M -- yes --> MX(["Its max-tasks"])
  M -- no --> CAP
```

- **An explicit value wins** over the derived one.
- **Both are pod settings.** The derived value is part of the pod settings like an explicit one, so a profile of 4 tasks and one of 3 never share a pod.
- **They are the pod's capacity.** A pod takes a task only while it has room for its requests ([capacity](../glossary.md#capacity), [shared pods](../inference/pods.md#shared-pods)).
- **More requests wait.** Requests beyond them, such as those of another repository's tasks on the same pod, wait in the gateway's queue, without error, and cost nothing while they wait ([the queue](../inference/self-hosted.md#the-queue)).
- **Older Ollama images derive nothing.** The images that cannot apply Ollama settings get no derived `num-parallel` ([Ollama's pod images](ollama.md#pod-images)).

**Example.** A repository has four pod profiles:

```yaml
profiles:
  - name: review
    tasks: 4
  - name: fix
    max-tasks: 3
  - name: bulk
    min-tasks: 2
  - name: misc
```

`bulk` has `min-tasks` alone, so the run's cap is 10.

| Profiles | Run's cap | `review` | `fix` | `bulk` | `misc` | Top level |
| --- | --- | --- | --- | --- | --- | --- |
| All four | 10 | 4 | 3 | 10 | 10 | 10 |
| `review` and `fix` only | 4 | 4 | 3 | — | — | 4 |

## Context and the GPU

A pod serves its model and its K/V cache wholly on the GPU, with the largest [context](../glossary.md#context) that fits there. The context and the parallel requests it fits with are its [fit](../glossary.md#fit).

- **The floor.** 64000 tokens, the least Ollama's docs recommend for agents and coding tools ([context length](../web/ollama/context-length.md)). A model whose own context is smaller gets its own.
- **The candidates.** The floor, every multiple of 4096 above it, and the model's own context, the largest.
- **With the context key** (`context-length` or `max-model-len`), the pod serves that context or fails to start.
- **Without it,** the pod's [gateway](../glossary.md#gateway) finds the largest candidate that fits: [Ollama's memory](ollama.md#memory), [vLLM's memory](vllm.md#memory).
- **The agent is told it.** The context served is the context length that `open-key` reports and the agent gets, so OpenCode compacts the conversation before it reaches it.

When the model does not fit, even at the floor, the pod's start fails:

1. The gateway reports the failure in its status, with what to change. It terminates itself 2 minutes later.
2. `open-key` stops the run with the gateway's message, in its log.
3. The pod is terminated. The tasks waiting for it fail too, rather than create another pod of the same settings.

To serve a larger context, or to fit at all:

| Lever | Ollama | vLLM |
| --- | --- | --- |
| Fewer parallel requests | `num-parallel`, or the profile's `tasks` or `max-tasks` | `max-num-seqs`, or the profile's `tasks` or `max-tasks` |
| A quantized K/V cache | `kv-cache-type: q8_0`: half the cache's memory, with some loss of precision | `kv-cache-dtype: fp8`: half the cache's memory |
| Skip a vision tower | — | `language-model-only: true`; the agent then reads text only ([images](#images)) |
| A GPU with more memory | `gpu` | `gpu` |

## Images

The agent reads images, such as the design stage's screenshots, only when Codeman knows its model can. `open-key` decides it on every run, a joined pod's included, logs why, and passes it to the agent job in the run's handle.

| Engine | The model reads images when |
| --- | --- |
| Ollama | The pod's gateway reports that Ollama's `/api/show` lists the model's `vision` capability ([show model details](../web/ollama/show-model-details.md)) |
| vLLM | The model's `config.json` on Hugging Face, at `main`, has a `vision_config` and does not set `language_model_only: true`, and the `vllm` block does not set `language-model-only: true` |

Otherwise the model reads text only: OpenCode replaces each image with an error saying the model cannot read it ([transform.ts](../web/opencode/opencode-packages-opencode-src-provider-transform-ts-at-545f51d.md)).

- **Why not always.** An image sent to a model that cannot read it would make the engine refuse the whole request.
- **When Codeman cannot tell,** such as when Hugging Face does not answer, the model reads text only and the run goes on.
- **Older gateways.** The gateways of Codeman's images pinned before 2026-10-28 do not report it, so the Ollama models of versions that pin them read text only. vLLM pods do not depend on the image.

> [!NOTE]
> Models on [Serverless](../inference/serverless.md) read text only: nothing tells whether an endpoint's worker serves its model's vision tower.

## Errors common to both blocks

Codeman checks each key and value before any pod is created, and stops the run naming the line.

| Problem | Ollama's message | vLLM's message |
| --- | --- | --- |
| An unknown key, a typo or another of the engine's options | "`ollama` does not accept `num-paralel`; it takes `context-length`, `num-parallel`, … and `load-timeout` (docs/settings/ollama.md)." | "`vllm` does not accept `max-num-seq`; it takes `max-model-len`, `max-num-seqs`, … and `async-scheduling` (docs/settings/vllm.md)." |
| A key written as the variable or the argument | "`ollama` takes its keys in kebab-case, without `OLLAMA_`: write `num-parallel`, not `OLLAMA_NUM_PARALLEL`." The same for `num_parallel` | "`vllm` takes its keys in kebab-case, without `--`: write `max-num-seqs`, not `max_num_seqs`." |
| A refused key | "`ollama` cannot set `host`: Codeman runs Ollama on the pod's loopback, where only its gateway reaches it." | "`vllm` cannot set `host`: Codeman serves the run's model on the pod's loopback, behind its gateway." |
| A value of the wrong type | "`ollama`'s `num-parallel` must be a whole number, at least 1." | "`vllm`'s `tool-call-parser` must be one of vLLM 0.32.0's, such as `qwen3_xml`, not `qwen4` (docs/settings/vllm.md)." |
| Another engine | "With `runpod-pod`, `ollama` configures the engine `ollama`, not `vllm`." | The same, with `vllm` |
| Another provider | "`runpod-serverless` does not accept `ollama`; besides `model`, it takes `engine` and `endpoint`." | "`runpod-serverless` does not accept `vllm`; …" |

Serverless endpoints keep their worker's own settings ([Serverless](../inference/serverless.md)). vLLM has more errors of its own ([vLLM's errors](vllm.md#errors)).

## Pod images

A pod starts from its engine's official image, which Codeman picks by the engine. Its command is the [bootstrap](../glossary.md#bootstrap), which gives the image Codeman's gateway ([starting](../inference/pods.md#starting-1)).

| Engine | Image | Size, compressed | `pod-image` input |
| --- | --- | --- | --- |
| Ollama | `docker.io/ollama/ollama` | 3.37 GB | Replaces it |
| vLLM | `docker.io/vllm/vllm-openai` | 9.21 GB | Ignored: vLLM pods always run the pinned image |

- **Pinned.** Pods run the image pinned by its index digest in `ENGINE_RELEASES` in [`src/inference/images.ts`](../../src/inference/images.ts), not the latest release ([pinned pod image](../glossary.md#pinned-pod-image)). Pinning is in [the release policy](../security/release-policy.md#pin-a-new-engine-version), and the engines' versions in [dependencies](../development/dependencies.md#ollama).
- **Checked.** `open-key` checks each pinned release before any pod is swept, joined or created, and a block stops the run ([release policy](../security/release-policy.md)).
- **Pulled by each pod.** Each new pod pulls its own image. Runpod bills the pull; Salad does not, and Codeman counts it only when it cannot tell when Salad began billing the pod ([spend](../budget/spend.md#the-months)).
- **Serving on Salad.** Salad pods need a gateway that listens on IPv6 and ends the pod by exiting. `IMAGES_BEFORE_SALAD` lists Codeman's older images, which `salad-pod` refuses before any group is created ([Salad's pod images](../installation/salad.md#pod-images)).
- **No pinned image.** A version of Codeman whose `ENGINE_RELEASES` has no image for an engine stops that engine's runs in `open-key`, before any pod is created, at no cost ([vLLM's pod images](vllm.md#pod-images)). With `engine: ollama` and no `pod-image` input, a task that would create a pod stops with "No pod image is pinned; see docs/installation/runpod.md#pods."
- **Images that cannot apply Ollama settings** are in [Ollama's pod images](ollama.md#pod-images).

### An image of your own

The `pod-image` input on the `open-key` step, `<image>@sha256:<digest>`, replaces the Ollama image. The bootstrap starts in it as in the official one, so the image needs:

| For | The image needs |
| --- | --- |
| Running the bootstrap and Node.js | `sh`, `tar` and `gzip`, on linux-x64 with glibc |
| Downloading | One of `curl`, `wget`, `python3` or `openssl` |
| Checking a SHA-256 | One of `sha256sum`, `openssl` or `python3` |
| Serving | `ollama` on its `PATH`, or the pod's start fails, saying so |

Codeman guarantees nothing else of it. The [release policy](../security/release-policy.md#an-image-of-your-own) does not check it, and nothing compares its contents with an audit.

## The cache of fits

The [cache of fits](../glossary.md#cache-of-fits) keeps, in the [backend](../backend/data-layout.md), the context that fitted the same settings before. A pod that starts from it skips most of the search.

| | Ollama | vLLM |
| --- | --- | --- |
| Key | The image, the model, the GPU type, and the Ollama variables but `OLLAMA_CONTEXT_LENGTH`, the derived `num-parallel` included | The image, the model, the GPU type, the engine, and the vLLM settings but `max-model-len`, the derived `max-num-seqs` included |
| Read | By the task that creates a pod, without `context-length` | By the task that creates a pod, without `max-model-len` |
| Given to the pod | `CODEMAN_FIT`, less [the margin](#the-margin), with the model's digest | `CODEMAN_FIT`, less the margin |
| Used | Only for the same model digest, and checked like any other try | As vLLM's first start, without auto-fit |
| Written | By the same task, after a search, with the model's own context | By the same task, after a search, with the model's own context: from vLLM's auto-fit, or kept from the record when the search started from it |
| Replaced | When the cached context no longer fits: the pod searches again, and the task records the new one | The same |

When the cache cannot be read, `open-key` warns, and the pod searches for its context itself. When it cannot be written, `open-key` warns, and the next pod searches again.

### The margin

Hosts of the same GPU type can leave different amounts of free memory: Salad's hosts run Windows with WSL2, which reserves a part of the GPU's memory that varies. A cached context found on one host may then fall just short on another, which costs a restart. So a pod starts a little below a cached context that the GPU's memory bounded.

| Cached context | The pod starts with |
| --- | --- |
| Below the model's own, or without the model's own recorded | ⌊cached × (100 − `fit-margin`) ÷ 100 ÷ 1024⌋ × 1024, at least the floor of 64000, at most the cached context |
| The model's own | The cached context: memory did not bound it |

- **`fit-margin`** is a whole percentage, 10 by default, from 1 to 50; `0` turns the margin off. It is a setting of `runpod-pod` and `salad-pod`, at the top level or in a profile ([providers](providers.md)). Pods whose margins differ do not share a pod: a margin other than 10 is part of the [pod settings](../glossary.md#pod-settings).
- **`open-key` applies it** to the context it gives the pod in `CODEMAN_FIT`, and logs it, such as "The cache of fits gives these settings a context of 131200 tokens; with the margin of 10% (`fit-margin`), the pod starts with 117760."
- **The engines take it as any cached context.** Ollama tries it first, then searches the multiples of 4096 below it when it does not fit ([Ollama](ollama.md#the-computed-context)); vLLM starts with it, and restarts with a smaller one when its cache holds too few requests ([vLLM](vllm.md#without-max-model-len)).
- **The cache keeps what the search found.** A pod that serves the reduced context writes nothing, so the next pod starts again from the same record. Only a pod whose reduced context still falls short searches, and records what it found.
- **A fresh search has no margin.** It measures the host it runs on.

**Example**, from Salad's vLLM pods on 2026-11-26: a search found 131200 tokens, whose K/V cache held 1.01 requests. Another host of the same GPU class held 0.998 requests of it, and restarted vLLM. With the margin, the next pod starts with 117760 tokens, about 10% fewer, and serves at once.

## From settings to the pod

```mermaid
sequenceDiagram
  participant O as open-key
  participant B as Backend
  participant R as Runpod or Salad
  participant G as Pod gateway
  participant E as Engine
  O->>O: Check the block, derive the parallel requests
  O->>O: Check the releases against the release policy
  O->>B: Read the cache of fits
  O->>R: Create the pod with the settings in its environment
  R->>G: Start the container: its bootstrap downloads, checks and runs the gateway
  G->>G: Check the settings again
  loop Until a context fits
    G->>E: Start or load with a context
    E-->>G: Where the model went, or what the cache holds
  end
  O->>G: Poll the status
  G-->>O: The settings applied and the fit, or the failure
  O->>B: Record the fit, after a search
  O->>O: Log it, and give the agent the context
```

1. **`open-key` resolves the block.** It checks every key, derives the parallel requests, checks the pod's releases against the [release policy](../security/release-policy.md), and hashes the pod settings ([pods](../inference/pods.md)).
2. **It reads the cache of fits**, when the task creates the pod.
3. **It creates the pod**, with the [bootstrap](../glossary.md#bootstrap) as its command, and the settings in its environment:

   | Variable | Holds | Example |
   | --- | --- | --- |
   | `CODEMAN_ENGINE` | The engine | `vllm` |
   | `CODEMAN_OLLAMA` | The Ollama variables as JSON, the derived `num-parallel` included; only when there are some | `{"OLLAMA_NUM_PARALLEL":"4"}` |
   | `CODEMAN_VLLM` | The vLLM settings as JSON, by key, the derived `max-num-seqs` included | `{"max-num-seqs":"4","tool-call-parser":"qwen3_xml"}` |
   | `CODEMAN_GPU_MEMORY_GB` | The GPU type's memory, from Runpod's catalog or the Salad class's name; Ollama pods only | `96` |
   | `CODEMAN_FIT` | The cached context, from the cache of fits, less [the margin](#the-margin) | `{"contextLength":117760}` |

4. **The gateway checks them again**, against the same list of keys. A pod terminates itself, saying why, when it cannot read them, or when its `CODEMAN_ENGINE` names an engine the gateway does not serve. The environment, not the image, names the engine: an image without the engine's command (`ollama` or `vllm`) on its `PATH` fails the pod's start, saying so.
5. **The gateway starts the engine** on the pod's loopback with the settings, and Codeman's own settings on top. It logs the settings, such as "Ollama settings: OLLAMA_NUM_PARALLEL=4." or "vLLM settings: max-num-seqs=4, tool-call-parser=qwen3_xml."
6. **It fits the model** to the GPU, by each engine's rules ([Ollama](ollama.md#memory), [vLLM](vllm.md#memory)).
7. **It reports in its status** the settings it applied and the fit. `open-key` requires both, exactly as requested, or fails the run like a pod that did not serve.
8. **`open-key` logs the fit**, records it in the cache of fits when its task created the pod after a search, and gives the agent the context served.
