---
status: in progress
created_at: 2026-12-08T10:00:00-03:00
updated_at: 2026-12-14T21:31:44-03:00
commit: ef8a9e6
---

# Generate images, video, audio and 3D on pods and OpenRouter

## Goal

The agent of a stage can generate images, video, speech, music and 3D meshes with generator models: on the same pod as its language model, or on OpenRouter under the run's own task key. The agent refines the prompts and calls each generator as a tool; the results land in its work tree as files. Codeman publishes a stage for each modality, and any other stage gets the same tools when the settings serve it a generator.

## Context

### Where it comes from

- The [investigation of multi-service pods](2026-10-30-investigate-multi-service-pods.md) proved a supervisor of several services on CPU, resolving outside and verifying inside the pod, and Python from `python-build-standalone` with hashed wheels ([E2 to E4](2026-10-30-investigate-multi-service-pods.md#findings)). Its decisions 1 (the supervisor lives in the pod), 2 (coexist or swap by the fit), 4 (an adapter per engine family), 6 (resolve outside, verify inside) and 7 (the primary engine is the pod's image) stand. Its decision 3 (superset matching) is replaced by decision 5 below.
- [Part 1](2026-10-30-start-pods-from-official-engine-images.md) gave pods official images, the bootstrap and the [release policy](../security/release-policy.md).
- Since then, `main` gained what this plan builds on:
  - [stage instructions](../tasks/stage-instructions.md): new stages with their own contracts, and `stages` conditions that take any name;
  - the [team chat](../tasks/teams.md#the-chat): a dependency-free MCP server outside the jail, reached through a bind-mounted Unix socket;
  - the [split of a pod's cost by its requests](2026-12-04-count-a-pods-cost-by-its-requests.md), with the gateway's [queue](../inference/self-hosted.md#the-queue);
  - the [preview](../tasks/preview.md) and [design](../tasks/stages.md) stages, which draw images with HTML, SVG and the browser today.
- The previous draft of this plan, "Serve several models in one pod", left generators to a later part. The maintainer made them the goal on 2026-12-08, then added OpenRouter's generators to this plan and renamed the settings key `pod` to `group`.

### Answered by the maintainer

On 2026-11-25 and 2026-12-08:

1. **Generators are tools, not agents.** The language agent of a stage writes and refines the prompts, calls the generator, and judges the result.
2. **Profiles have roles.** A profile whose model is a language model serves a stage's agent. A profile whose model is a generator serves that stage's tool of the model's kind. Both use the same conditions (`stages`, `min-stages`, …).
3. **`group: <name>` puts profiles on one [instance](../glossary.md#instance).** Decision 4 gives the rules. "key" was rejected as the name: it means credentials across Codeman.
4. **A model's kind is inferred,** and declared only when it cannot be.
5. **Codeman publishes a stage per modality.** Other stages (preview, design, a repository's own) get the tools by the same rule.
6. **Every modality now:** image, video, audio and 3D, on one branch. Models on pods are recent, high-quality, and licensed MIT or Apache-2.0.
7. **How the work is done:** subagents take the steps in order on `features/multi-service-supervisor`. Docker on the maintainer's machine serves spot tests. At the end, the maintainer gets the parameters of the E2E workflow to run on GitHub, then opens the pull request.
8. **OpenRouter's generators are in this plan,** with the run's one task key for the agent and its tools.
9. **Decisions 1 to 15 below:** each recommendation accepted, on 2026-12-08.
10. **Decisions 16 to 18,** from step 2's audit: answered the same day, with TripoSR for 3D.
11. **Decision 18, revised on 2026-12-09:** VoxCPM2 for speech, after step 8's test of Qwen3-TTS failed.
12. **A generator's pod of its own, on 2026-12-09:** `open-key` opens it, as step 10's note asked (decision 4).

### What the code has today

From a read of `main` at `2907f72`:

| Area | Today | Gap |
| --- | --- | --- |
| Settings | Profiles set `provider`, `model`, the provider's settings and conditions (`src/settings.ts`) | No `group` key, no kind |
| Engines | `ollama` and `vllm` (`src/inference/engines.ts`) | No generator engine |
| Registry | A pod matches by equality of `podSettingsKey`, one model (`src/inference/registry.ts`, `src/inference/selfhosted.ts`) | One model per pod |
| Gateway | Chat, completions and models routes, one queue, one engine; may import only `node:` modules (`src/gateway/`) | No generator routes; Runpod's proxy cuts a request at 100 seconds |
| OpenRouter | The key jobs call the management API (`src/inference/openrouter.ts`); OpenCode calls chat completions with the task key, which it reads from its environment in the jail (`src/harness/opencode.ts`) | No generation API, no models API |
| Agent's tools | One MCP server, the team chat, only in team jobs (`HarnessOptions.chat`) | No tool for single agents |
| Stages | Names match `^[a-z][a-z0-9-]{0,39}$` | `3d` is refused, as it is as a GitHub Actions job ID |
| Changes | `max-file-bytes` defaults to 1 MiB; a contract's `max-bytes` caps a run at 64 MiB | Video and meshes exceed 1 MiB |
| Salad | Each environment value holds at most 1,000 characters | A pod's manifest cannot travel as one variable |
| Python | Not used in production; `release-policy.ts` already checks PyPI on OSV | Everything for a Python engine |
| E2E fake OpenRouter | Keys, the current key, credits, analytics and chat completions (`e2e/fakes/openrouter/`) | No model record, no generation route |

### The models found for pods

From the research recorded in `docs/web/` (`b9a090c`, and `5026b67` for TripoSR), each license read from the model's own repository at a pinned commit:

| Kind | Recommended | License | Size, GPU | Library | Alternative |
| --- | --- | --- | --- | --- | --- |
| Image | [FLUX.2 \[klein\] 4B](../web/hugging-face/black-forest-labs-flux-2-klein-4b-at-e7b7dc2.md): text-to-image and editing | Apache-2.0 | About 16 GB of weights; about 13 GB of GPU memory, with CPU offload | diffusers `Flux2KleinPipeline` ([FLUX.2](../web/diffusers/flux2.md)) | [Z-Image-Turbo](../web/hugging-face/tongyi-mai-z-image-turbo-at-f332072.md), text-to-image only |
| Video | [Wan2.2 TI2V-5B](../web/hugging-face/wan-ai-wan2-2-ti2v-5b-diffusers-at-b8fff73.md): text- and image-to-video, 720p at 24 fps | Apache-2.0 | 34 GB download; at least 24 GB with offload; a 5-second clip in under 9 minutes on a consumer GPU | diffusers `WanPipeline` ([Wan](../web/diffusers/wan.md)) | [Kandinsky 5.0 T2V Lite](../web/hugging-face/kandinskylab-kandinsky-5-0-t2v-lite-sft-5s-diffusers-at-c792ccc.md), MIT |
| Speech | [VoxCPM2](../web/hugging-face/openbmb-voxcpm2-at-7936080.md): 30 languages, a voice from the text alone or from a description, 48 kHz (decision 18, revised) | Apache-2.0, weights and code ([LICENSE](../web/openbmb/voxcpm-license-at-19b6bf7.md)) | 4.96 GB; about 8 GB of GPU memory | [`voxcpm` 2.0.3](../web/pypi/voxcpm-2-0-3.md), installed without its declared tree, in diffusers' environment | None: [Qwen3-TTS](../web/hugging-face/qwen-qwen3-tts-12hz-1-7b-customvoice-at-0c0e305.md) does not run on transformers 5, and [OmniVoice](../web/hugging-face/k2-fsa-omnivoice-at-3fc979d.md)'s weights are non-commercial |
| Music | [ACE-Step 1.5 XL turbo](../web/hugging-face/ace-music-acestep-v15-xl-turbo-diffusers-at-200ba99.md) | MIT | 11 GB; under 4 GB offloaded | diffusers `AceStepPipeline` ([ACE-Step](../web/diffusers/ace-step-1-5.md)) | None permissive and recent |
| 3D | [TripoSR](../web/hugging-face/stabilityai-triposr-at-5b52193.md): image-to-mesh with vertex colours (decision 16) | MIT, weights and code ([LICENSE](../web/vast-ai-research/triposr-license-at-107cefd.md)) | 1.7 GB; about 6 GB; runs on CPU | Its own code, not on PyPI ([README](../web/vast-ai-research/triposr-readme-md-at-107cefd.md), [requirements](../web/vast-ai-research/triposr-requirements-txt-at-107cefd.md)) | None |

Rejected for their licenses, each with its page: [Qwen-Image 2.1](../web/hugging-face/qwen-qwen-image-2-1-at-d26bb61.md) and [FLUX 3 klein](../web/hugging-face/black-forest-labs-flux-3-image-klein-at-3b767ff.md) (non-commercial or capped by revenue), [LTX-2.5](../web/hugging-face/lightricks-ltx-2-5-diffusers-at-6c8059a.md) (community license), [HunyuanVideo 1.5](../web/hugging-face/tencent-hunyuanvideo-1-5-at-9b49404.md) and [Hunyuan3D 2.1](../web/hugging-face/tencent-hunyuan3d-2-1-at-0b94677.md) (exclude the EU, the UK and South Korea), [TRELLIS.2](../web/hugging-face/microsoft-trellis-2-4b-at-af44b45.md) (MIT itself, but needs [DINOv3](../web/hugging-face/facebook-dinov3-vitl16-pretrain-lvd1689m-at-ea8dc28.md), [RMBG-2.0](../web/hugging-face/briaai-rmbg-2-0-at-6a88d6a.md) and [nvdiffrast](../web/nvlabs/nvdiffrast-license-txt-at-253ac4f.md), none permissive), and [TripoSG](../web/hugging-face/vast-ai-triposg-at-2c1c516.md) (MIT weights, but its model code is under Tencent's licenses, decision 16).

TripoSR's own code imports [`torchmcubes`](../web/tatsy/torchmcubes-license-at-a9ac95a.md) (MPL-2.0) for its marching cubes ([isosurface.py](../web/vast-ai-research/triposr-tsr-models-isosurface-py-at-107cefd.md)); its requirements add `rembg`, `gradio`, `xatlas`, `moderngl` and `imageio[ffmpeg]`, for background removal, the demo, texture baking and videos ([requirements](../web/vast-ai-research/triposr-requirements-txt-at-107cefd.md)). Codeman's patches drop them all ([TripoSR's patches](../development/dependencies.md#triposrs-patches)).

### What OpenRouter offers

From the pages recorded at `ef8a9e6`:

| Kind | API | Billing | Pages |
| --- | --- | --- | --- |
| Image and edit | `POST /api/v1/images/jobs`, submitted then polled; edits take source images in `input_references`; outputs are signed URLs; cancelled at 15 minutes | All or nothing; counted in the key's limit, which answers `403` `openrouter_key_limit` when spent | [Image Generation](../web/openrouter/image-generation.md), [image job](../web/openrouter/create-an-image-generation-job.md) |
| Video | `POST /api/v1/videos`, submitted then polled; text or a first frame; downloaded from `unsigned_urls` with the key; usually MP4 | Per second for most models; a hold at submit counts against the key's limit while the job runs | [Video Generation](../web/openrouter/video-generation.md), [Video Generation API](../web/openrouter/video-generation-api.md) |
| Speech | `POST /api/v1/audio/speech/jobs`, submitted then polled; MP3 for most models | Per character or per second; the pages name only the balance check | [Text-to-Speech](../web/openrouter/text-to-speech.md), [speech job](../web/openrouter/create-a-speech-generation-job.md) |
| Music | No API documented. Chat models with `audio` output, a Lyria model among the examples, stream PCM16 through chat completions | Audio output tokens | [Audio](../web/openrouter/audio.md), [Models API](../web/openrouter/models-api.md) |
| 3D | None: no 3D output modality | — | [models list](../web/openrouter/list-all-models-and-their-properties.md) |

- A model's record, `GET /api/v1/model/{author}/{slug}`, gives its `architecture.output_modalities` and the API paths that serve it, `endpoints` ([Get a model by its slug](../web/openrouter/get-a-model-by-its-slug.md)).
- Generated media stays in OpenRouter's storage up to 24 hours. Video is not eligible for zero data retention, and image and speech jobs never route to such endpoints ([Video Generation](../web/openrouter/video-generation.md), [image job](../web/openrouter/create-an-image-generation-job.md)).
- A spent key limit answers `403` with `limit_source` `openrouter_key_limit` ("Budget limits" in [Limits](../web/openrouter/limits.md#a-spent-key-limit-402-or-403), [Errors](../web/openrouter/errors-and-debugging.md), [Image Generation](../web/openrouter/image-generation.md)); Limits' "Handling 402 errors" still names a `402` with the same `limit_source`. The tool takes both.

## Decisions

Decisions 1 to 11 were answered on 2026-12-08: each recommendation, with `group` for `pod` and OpenRouter included. Decisions 12 to 15 came from OpenRouter's pages and were answered the same day: each recommendation. Decisions 16 to 18 came from step 2's audit and were answered the same day.

1. **The models on pods.** A dependency decision.
   - **Options:**
     - (a) The recommended column above. TripoSG runs with Codeman's own patches: marching cubes from `scikit-image` (BSD) instead of `diso`, backgrounds removed with BiRefNet (MIT) or images required to have an alpha channel, no `pymeshlab`, and GLB written with `trimesh` (MIT). Its meshes have no texture.
     - (b) (a) without 3D: the `model-3d` stage waits for a permissive model with textures.
     - (c) The alternatives column, where a modality has one.
   - **Recommendation:** (a). Each model fits a 24 GB GPU alone, and the 3D patches touch only the loading and export paths.
   - **Answer (2026-12-08):** (a).
   - **Answer (2026-12-08), after decision 16:** for 3D, TripoSR instead of TripoSG, with [its patches](../development/dependencies.md#triposrs-patches): marching cubes from `scikit-image`, backgrounds removed with BiRefNet or images required to have an alpha channel, and GLB written with `trimesh`. Its meshes carry vertex colours, not textures.
   - **OpenRouter's models** fall outside this rule, which covers the weights Codeman downloads and runs. What they generate is subject to OpenRouter's and the model provider's terms; the docs tell users so (step 17).
2. **The engines on pods.** A dependency decision.
   - **Options:**
     - (a) **Codeman's own generator server**, a small Python program on the standard library's HTTP server, one process per family:
       - diffusers 0.43.0 for image, video and music ([PyPI](../web/pypi/diffusers-0-43-0.md));
       - `voxcpm` for speech, in diffusers' environment (decision 18, revised; `qwen-tts` in its own until then);
       - TripoSR in its own virtual environment (TripoSG until decision 16).

       Python comes from `python-build-standalone`. Wheels are installed with `pip --require-hashes` from a lock that `open-key` resolves under the release policy: the whole tree's minimum age and OSV for PyPI. Torch's CUDA wheels come from `download.pytorch.org`, a new external service: several GB, without attestations.
     - (b) **vLLM-Omni's official image as the primary** ([image](../web/docker-hub/vllm-vllm-omni-v0-34-0.md), [models](../web/vllm-omni/vllm-omni-docs-models-supported-models-md-at-06a2882.md)). It serves image, video and speech, but needs a GPU, so the CPU e2e suite cannot run it, and it has no 3D.
     - (c) **SGLang's diffusion serving** ([README](../web/sglang/sglang-python-sglang-multimodal-gen-readme-md-at-168f85b.md)): a very large pinned tree, no speech, and only Hunyuan3D for 3D.
   - **Recommendation:** (a). It keeps the pod's image as today's, runs on CPU for the e2e suite, and covers 3D.
   - **Cost:** a pod downloads Python, torch and the weights at start. About 10 to 20 minutes and 60 GB of disk for every modality on one pod; a group downloads only the generators it serves.
   - **Answer (2026-12-08):** (a).
3. **How a model's kind is known.** Kinds: `text`, `image`, `video`, `speech`, `music`, `3d`.
   - **Options:**
     - (a) **Inferred.** On `openrouter`, from the model's record: `/api/v1/images` in its `endpoints` is `image`, `/api/v1/videos` is `video`, `/api/v1/audio/speech` is `speech`, and `/api/v1/chat/completions` with `text` output is `text`. On pods, in this order:
       1. Ollama's `/api/show` `capabilities` ([capabilities](../web/ollama/types-model-capability-go-at-v0-40-10.md));
       2. the Hub's `diffusers:<Class>` tag, mapped by a table of Codeman's;
       3. `pipeline_tag` ([the Hub's tasks](../web/hugging-face/huggingface-js-packages-tasks-src-pipelines-ts-at-9e6a8fa.md));
       4. `config.json`'s `architectures`.

       When none says, or a model has more than one kind, a `kind` key in the profile is required, and the run stops with an error that says so.
     - (b) `kind` is always declared.
   - **Recommendation:** (a). `pipeline_tag` is sometimes misleading (FLUX.2 klein says `image-to-image`), so the class table comes before it.
   - **Answer (2026-12-08):** (a), with OpenRouter's record on `openrouter`.
4. **The settings' shape.** A public interface change.
   - A profile key `group: <name>`. Profiles with the same name share one [instance](../glossary.md#instance), and must have the same provider and account; on pods, also the same `gpu`, `hosts`, `priority`, `pod-reuse` and `fit-margin`. Model, engine and conditions may differ.

     | Provider | A group |
     | --- | --- |
     | `runpod-pod`, `salad-pod` | One pod serves every model of the group; the first profile in the list's order is the primary engine |
     | `openrouter` | One [task key](../glossary.md#task-key) per run covers the agent and its tools, under one budget limit |
     | `runpod-serverless` | More than one model is a settings error; it serves no generator |

   - A generator profile on a pod outside any group is a pod of its own. Decision 12 covers OpenRouter.
   - **Answer (2026-12-08):** this shape, with OpenRouter and without Serverless.
   - **Answer (2026-12-09), on a tool outside the agent's instance:** `open-key` also opens a run on the generator's own pod, its group's or its own, found or created like any pod, with that pod's settings hash, manifest and generators. It passes that run's token to the agent job encrypted, as the agent's own credential (`CODEMAN_KEY_ENCRYPTION_SECRET`). `close-key` ends that run, and `release-pod` releases that pod. So an agent on OpenRouter, or on another pod, may use a generator on a pod (step 10b).
   - **Example:**

     ```yaml
     profiles:
       - name: director          # the agent of the media stages
         stages: [image, video, audio, model-3d, preview]
         provider: runpod-pod
         gpu: NVIDIA RTX 4090
         model: qwen3-coder:30b
         group: studio
       - name: painter           # their image tool, on the same pod
         stages: [image, preview]
         model: black-forest-labs/FLUX.2-klein-4B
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
5. **How a pod matches tasks.**
   - **Options:**
     - (a) One settings hash for the whole group's manifest: a pod matches only the same group.
     - (b) Superset matching, as the investigation decided.
   - **Recommendation:** (a). A group always starts the same pod, so a superset never arises, and the registry's query stays an equality. The pod's capacity is its agent seats, as today. A pod whose services must swap takes one task.
   - **Answer (2026-12-08):** (a). The group hash applies to pods; on OpenRouter, a group has no pod and means one task key per run.
6. **Coexist or swap, on a pod.**
   - Services coexist when the primary at its floor context and each generator's peak fit the GPU together. Each generator's peak comes from a table, filled by step 13's measurements.
   - Otherwise they swap: the primary unloads while a generator runs, and the generator unloads after its job.
     - Ollama unloads with `keep_alive: 0`.
     - vLLM uses sleep mode level 1, or stops and restarts, decided by the measurements ([sleep mode](../web/vllm/sleep-mode.md)).
   - If a generator does not fit even alone, `open-key` refuses the run before the pod is created.
   - **Recommendation:** this rule.
   - **Answer (2026-12-08):** this rule; vLLM's mode at step 13.
   - **Answer (2026-12-10),** from step 13's measurements: vLLM sleeps at level 1 by default, with `VLLM_SERVER_DEV_MODE=1`, whose routes stay on the pod's loopback. Before each swap, when the host's memory cannot hold vLLM's weights beside the generator's, it restarts instead; it also restarts when a sleep or a wake-up fails (step 19). Each generator's peak (the table) stays open: decision 19.
7. **Stage names.** A stage's name is also a job ID in the pipeline, which must start with a letter.
   - **Options:**
     - (a) `image`, `video`, `audio` and `model-3d`; the kind stays `3d`.
     - (b) `mesh` for 3D.
   - **Recommendation:** (a).
   - **Answer (2026-12-08):** (a).
8. **The tool.**
   - An MCP server outside the jail, one per agent job, modeled on [the chat](../tasks/teams.md#the-chat). `HarnessOptions.chat` becomes a list, so a team agent has both.
   - It writes the result into the work tree as the agent, only under the stage's `changes`, and returns the path and the file's metadata, never the media or a URL.
   - Its tools are `generate_image`, `edit_image`, `generate_video` (from text or an image), `generate_speech`, `generate_music` and `generate_3d`.
   - Each tool caps its call: resolution, seconds, steps, and how long it waits.
   - **On a pod:** it holds the run token, which never enters the jail. It submits a job to a new gateway route, authorized by the run token, and polls it, since Runpod's proxy cuts a request at 100 seconds. Each job is a request of the gateway, so the [split by requests](../inference/pods.md#splitting) prices it as today.
   - **On OpenRouter:** it calls OpenRouter's generation APIs with the run's task key. The agent already holds that key in the jail for its model ([the run's task key](../security/secrets.md#the-runs-task-key-or-run-token)), so the tool exposes nothing new.
     - Image and edit go to image jobs, video to the Videos API, speech to speech jobs ([What OpenRouter offers](#what-openrouter-offers)). An edit's or a video's source image goes as a data URL read from the work tree.
     - Each call checks its parameters against the model's catalog entry, submits, then polls every 10 to 30 seconds until a terminal status or its cap. It never resubmits after a `5xx`, since the job may have started and bill ([Video Generation API](../web/openrouter/video-generation-api.md)).
     - The key goes only to OpenRouter's origin: polling and download URLs are checked against it first. Signed URLs open the media without a key, so they never reach the agent or a log.
     - A spent key (`402` or `403` with `openrouter_key_limit`) ends the call with "budget spent", as the gateway's `402` does.
     - The cost is the key's, exact, as today; a running video's hold counts against the key's limit.
   - **Recommendation:** this design. A tool appears only when a generator profile of its kind serves the stage.
   - **Answer (2026-12-08):** this design, with OpenRouter.
9. **File sizes.**
   - **Options:**
     - (a) A new contract field, `max-file-bytes`, up to 64 MiB, which the media stages set. Outputs use compressed formats: WebP, MP4 (H.264), Opus or MP3, and GLB. The issue's preview links gain video, audio and 3D kinds.
     - (b) Each repository raises its own `max-file-bytes` setting.
   - **Recommendation:** (a). The limit then belongs to the stage that needs it.
   - **Answer (2026-12-08):** (a). Decision 14 covers OpenRouter's formats.
10. **Measurements and the pod check.** A CI change, and money.
    - `e2e/live` gains a `generate` check per kind (image, video, speech, music, 3D), and measures swaps: wake and load times, and the peak memory of each generator.
    - A video check takes about 10 to 15 minutes on a 24 GB GPU, plus a 35 GB download.
    - **Recommendation:** keep the US$ 1 cap per dispatch, and raise it only if a check cannot fit, with the maintainer's approval. Checks run only when the maintainer dispatches them.
    - **Answer (2026-12-08):** this recommendation. Decision 15 covers OpenRouter.
11. **The CPU e2e suite.** A CI change.
    - **Options:**
      - (a) A new Docker profile `generators`, and a group of the same name in the workflow's matrix. The real generator server runs on CPU with tiny checkpoints:
        - [tiny FLUX.2 klein](../web/hugging-face/optimum-intel-internal-testing-tiny-random-flux-2-klein-at-98b78e8.md);
        - [tiny Wan](../web/hugging-face/erland-tiny-wan2-1-t2v-debug-at-f7f0c24.md);
        - a tiny random VoxCPM2, generated from [VoxCPM2](../web/hugging-face/openbmb-voxcpm2-at-7936080.md)'s pinned `config.json` with a fixed seed while the e2e image is built (decision 18, revised: no tiny checkpoint is on the Hub, and none is hosted); [tiny Qwen3-TTS](../web/hugging-face/optimum-intel-internal-testing-tiny-random-qwen3-tts-customvoice-at-f4d8afa.md) until then.

        A fake generator stands for music and 3D, which have no tiny checkpoint or no CPU path.
      - (b) A fake generator for every kind.
    - **Recommendation:** (a). The real server, its downloads and its checks then run in every suite.
    - **Answer (2026-12-08):** (a). The same group runs the OpenRouter scenarios against the extended fake (step 15).
    - **Answer (2026-12-08), after decision 16:** 3D runs the real TripoSR on CPU; only music stays a fake. Its one checkpoint is 1.7 GB ([model](../web/hugging-face/stabilityai-triposr-at-5b52193.md)). A spot test on 4 CPUs (linux/amd64, Docker) loaded it in 14 s and made a mesh in about 16 s at marching-cubes resolution 64, with 4.7 GB of peak memory ([the audit](../development/dependencies.md#each-dependency)), so a small generation fits the suite. The suite uses resolution 64.
12. **An OpenRouter generator profile outside its agent's group.** Grouping on OpenRouter means one task key per run; a generator profile on `openrouter` without its agent's group has no rule yet.
    - **Options:**
      - (a) It is an instance of its own: a second task key in the run, with its own share of the run's budget reservation.
      - (b) It must share its stage's agent's group, which is then on `openrouter` too; anything else is a settings error. Pods keep a generator pod of its own.
      - (c) Every generator profile must share its agent's group, on every provider.
    - **Recommendation:** (b). One OpenRouter key per run keeps the budget, the watch and `close-key` as they are.
    - **Answer (2026-12-08):** (b).
13. **Music on OpenRouter.** OpenRouter documents no music API: chat models with `audio` output stream PCM16 through chat completions, and the speech endpoint's Seed Audio takes prompts for effects and ambience ([Audio](../web/openrouter/audio.md), [Text-to-Speech](../web/openrouter/text-to-speech.md)).
    - **Options:**
      - (a) No music on OpenRouter: a model whose only generator output is `audio` is refused as a generator, and music runs on pods.
      - (b) A `generate_music` client over chat completions' streamed PCM16, written as WAV, for profiles that declare `kind: music`.
    - **Recommendation:** (a). (b) relies on behavior OpenRouter does not document for music, and WAV breaks decision 9's formats.
    - **Answer (2026-12-08):** (a).
14. **Output formats on OpenRouter.** A public interface. Decision 9 fixes WebP, MP4 (H.264), Opus or MP3, and GLB. On OpenRouter, the format depends on the model: images default to the provider's, video is "usually" MP4 with no codec stated, and some speech models refuse MP3 ([Image Generation](../web/openrouter/image-generation.md), [Video Generation API](../web/openrouter/video-generation-api.md), [Text-to-Speech](../web/openrouter/text-to-speech.md)).
    - **Options:**
      - (a) Ask for decision 9's format where the model takes it, else keep what OpenRouter returns when its media type is on an allowlist (PNG, JPEG, WebP; MP4; MP3, WAV). No transcoding.
      - (b) Transcode in the agent job with `ffmpeg`: a new dependency on the runner.
      - (c) Only models that return decision 9's formats.
    - **Recommendation:** (a). The tool stays dependency-free, and the contract's `max-file-bytes` still caps each file.
    - **Answer (2026-12-08):** (a).
15. **A live OpenRouter check.** A CI change, and money.
    - **Options:**
      - (a) `e2e/live` gains an OpenRouter `generate` check for image, video and speech, each with the model's cheapest settings, under the US$ 1 cap, run only when the maintainer dispatches it. It also confirms what the pages leave unsaid: that speech counts against the key's limit, and the video's codec.
      - (b) The fake only.
    - **Recommendation:** (a). The fake follows the pages; only a real call shows where they are wrong.
    - **Answer (2026-12-08):** (a).
    - **Its secret, renamed on 2026-12-10:** `CODEMAN_OPENROUTER_API_KEY`, which the maintainer defined as a regular OpenRouter API key, used only by Codeman's code outside the jail; it was `CODEMAN_OPENROUTER_CHECK_KEY`. For now only this check reads it; the [API key plan](2026-12-10-reach-openrouter-with-an-api-key.md) extends its use. Refusing a management key, or a key with more than US$ 1 left, is the check's own rule, not the secret's.

16. **TripoSG's license.** Found by step 2's audit. `triposg/LICENSE` is Tencent's FlashVDM community license, and the transformer is based on HunyuanDiT under Tencent's: neither is licensed in the EU, the UK or South Korea ([the audit](../development/dependencies.md#finding-triposgs-model-code-is-under-tencents-licenses)).
    - **Options:** (a) no 3D on pods for now, decision 1's (b); (b) accept Tencent's terms; (c) a time-boxed search for an image-to-3D model whose weights and code are MIT or Apache-2.0, then (a) or that model.
    - **Recommendation:** (c), falling back to (a).
    - **Answer (2026-12-08):** (c), with [TripoSR](../web/hugging-face/stabilityai-triposr-at-5b52193.md): MIT weights and code ([LICENSE](../web/vast-ai-research/triposr-license-at-107cefd.md)). Codeman's patch replaces `torchmcubes` by `scikit-image`'s marching cubes. It outputs a vertex-coloured mesh, written as GLB with `trimesh`, runs on CPU, and needs about 6 GB of GPU memory ([README](../web/vast-ai-research/triposr-readme-md-at-107cefd.md)). TripoSG is dropped.
17. **The video encoder.** A dependency, found by step 2's audit. H.264 needs `libx264`, which every PyPI wheel that encodes it bundles under the GPL ([the audit](../development/dependencies.md#finding-h264-needs-a-gpl-encoder)).
    - **Options:** (a) imageio-ffmpeg's FFmpeg as a separate process, fed through a pipe; it also encodes Opus and MP3; (b) PyAV in the generator server's process; (c) WebM, with an FFmpeg Codeman builds and publishes.
    - **Recommendation:** (a).
    - **Answer (2026-12-08):** (a): imageio-ffmpeg's FFmpeg, run as a separate process fed through a pipe, for H.264 MP4 and for Opus and MP3. The GPL applies only to that program, which Codeman neither links nor ships: the pod downloads it from PyPI by hash.
18. **`qwen-tts`'s pins.** Found by step 2's audit. `qwen-tts` 0.1.1 pins `transformers==4.57.3`, with four high advisories fixed only in 5.x, and requires `gradio`, which brings Pillow 12.3.0 with critical ones ([the audit](../development/dependencies.md#finding-qwen-tts-pins-releases-with-high-advisories)).
    - **Options:** (a) install it without its dependencies, with transformers 5.24.1 and without `gradio`, if the tiny checkpoint runs on CPU; (b) keep its pins without `gradio`, with an exception per advisory; (c) VoxCPM2, after its audit.
    - **Recommendation:** (a) if the spot test passes, else (b).
    - **Answer (2026-12-08):** (a): `qwen-tts` with `--no-deps`, on transformers 5.24.1 and accelerate 1.16.0, without `gradio`, provided a CPU test with the tiny checkpoint passes. That test happens in step 8; if it fails, step 8 stops and reports.
    - **Answer revised (2026-12-09):** (c), VoxCPM2. Step 8's test failed: `qwen-tts` does not import or build on transformers 5.24.1 ([the test](../development/dependencies.md#finding-qwen-tts-pins-releases-with-high-advisories)), and (b)'s exceptions are not wanted. [OmniVoice](../web/hugging-face/k2-fsa-omnivoice-at-3fc979d.md), also evaluated, is rejected: CC-BY-NC weights, and a codec capped at 100,000 annual users.
      - [`openbmb/VoxCPM2`](../web/hugging-face/openbmb-voxcpm2-at-7936080.md) at `7936080`, with [`voxcpm` 2.0.3](../web/pypi/voxcpm-2-0-3.md) (tag `19b6bf7`): Apache-2.0, weights and code.
      - `voxcpm` is installed with `--no-deps`, on Codeman's own list: its declared tree brings `datasets` 3.6.0 and an `fsspec` with a high advisory, and five packages built from source ([the audit](../development/dependencies.md#voxcpm2-decision-18-revised)). It accepts transformers 5.24.1, accelerate 1.16.0 and torch 2.15.0 unpatched.
      - **One environment:** its list resolves to the same versions as diffusers' where they meet, so it joins the `diffusers` family's environment instead of having its own: one torch fewer to download on a pod that serves both.
      - The generator server sets torch's default dtype to bfloat16 while it builds the model: the package builds it in float32 first, about 9 GB of host memory. `audiovae.pth` loads with `weights_only=True`.
      - The e2e suite uses a tiny random VoxCPM2 generated from the pinned `config.json` with a fixed seed while its image is built: no hosting, no new service (decision 11).

19. **The table of generators' peaks.** Step 13 measured each generator's GPU memory at the check's cheap settings, not at the generator server's defaults or caps. A peak in the table lets a pod run vLLM or Ollama beside a generator instead of swapping, when both fit the GPU; a peak lower than the real one makes such a pod run out of memory.
   - **Options:**
     - (a) Leave the table empty: every group pod swaps, as today. Sleep mode makes a swap cost about a second.
     - (b) Fill it from step 21's measurements at the server's defaults, with a margin.
   - **Recommendation:** (a) for this branch; (b) later, if a pod on a large GPU is worth it.
   - **Answer (2026-12-11):** (b), measured on the two Blackwell GPUs the maintainer uses most: the RTX 5090 (32 GB), cheap, often on Salad, and the RTX PRO 6000 (96 GB), dear, but able to serve several tasks, or a language model beside its generators, without swapping. Each model's peak is the higher of the two, with a margin (steps 24 and 25).
20. **Hosts' CUDA,** from the maintainer on 2026-12-10: when a host's driver is older than an engine or the generators need, Codeman says so, naming the host's version and the one needed, so that the reason is clear and another attempt may land on a fitting host. On Runpod, a group pod with generators asks for a host with CUDA 13.0 or newer, Ollama's included (step 20).
21. **Side by side, on vLLM,** found while answering decision 19: when a pod's services coexist, vLLM still starts with its 92% of the GPU and fills it with K/V cache, so a generator beside it would run out of memory. It never showed, the table being empty. vLLM 0.32 takes the K/V cache's size in bytes (`kv_cache_memory_bytes`, [cache config](../web/vllm/vllm-config-cache-py-at-v0-32-0.md)); Ollama takes only what its model and context need.
   - **Answer (2026-12-11):** the gateway caps vLLM's K/V cache so the generators' peaks stay free when the services coexist (step 26), and the `generate` check proves it on an RTX PRO 6000 (step 27).
22. **The pod check's cost cap,** from the maintainer on 2026-12-11: US$ 2 a run instead of 1, for the RTX PRO 6000. The OpenRouter check's US$ 1 stays.
    - **Revised the same day:** the RTX PRO 6000 costs US$ 2.69 an hour on Secure Cloud. A cap of time alone would not bound a run's cost, so both stay: the workflow's `max-usd` sets one dispatch's cap, 2 by default and 5 at most (step 28).
23. **The host's memory,** found by the Ollama `generate` dispatch of 2026-12-11: on a Community Cloud RTX 3090, the video's generator server was killed with `SIGKILL` 75 seconds into loading Wan2.2, most likely by the host's memory, since the generators keep their pipelines in it with CPU offload; the same video passed on Secure Cloud L4s. Codeman asks for no host memory, and its error quoted the server's last lines, not the cause.
   - **Answer (2026-12-11):** a group pod asks for the host memory its generators need, and a generator server killed for lack of memory says so, as the host's fault (step 29).
24. **A GPU Ollama cannot use,** found by the Ollama `generate` dispatch of 2026-12-11 at `4802356`: on a Community Cloud RTX 4090 (24 GB), Ollama loaded `qwen2.5:0.5b` with 0.9 of its 0.9 GB off the GPU, and the pod failed with "does not fit the GPU… use a GPU with more memory". A model 27 times smaller than the GPU that gets no layer on it means Ollama found no GPU it could use, and it falls back to the CPU without failing; a Community Cloud RTX 4090 had failed vLLM's start with "CUDA unknown error" the day before. The message blamed the settings.
   - **Answer:** decision 20's, from the maintainer on 2026-12-10: Codeman says when the host is at fault, so that the reason is clear and another attempt may land on a working host (step 30).
25. **Ollama's slow first prompt,** found by the Ollama `generate` dispatches of 2026-12-11: the chat after the first job took 49.8 s and 65 s, the later ones about 1 s, though Ollama loaded again in under 3 s each time. The likely cause, from reading the code and Ollama's build presets at v0.40.10 (not yet in `docs/web/`): the check's first chat is the first prompt Ollama runs on the pod, since its loads run none, and Ollama's CUDA 13 library ships PTX only, so the driver compiles its kernels on first use and caches them; its CUDA 12 library ships compiled code for sm_80 to sm_120. The fix waits for the measure.
   - **Answer (2026-12-11):** measure first: the `generate` check sends a chat before any job (step 31). Once confirmed, choose between a short prompt at the end of Ollama's start, which moves the cost there, and `OLLAMA_LLM_LIBRARY=cuda_v12`, which removes it but changes how every Ollama pod runs.
   - **Measured (2026-12-14):** on a Runpod RTX A5000 at `ec704fc`, the check's chat before any job took 41.9 s, the chats after each job 1.1 to 2.9 s: the first prompt Ollama runs on a pod is the slow one, whatever ran before it.
   - **Recommendation:** a short prompt at the end of Ollama's start, which moves those 40 s into the start, billed as the start is, rather than `OLLAMA_LLM_LIBRARY=cuda_v12`, which changes the CUDA library of every Ollama pod.
26. **The pods' logs in the checks' reports,** asked by the maintainer on 2026-12-11: what the gateway, the engine and the generators print, which Runpod's and Salad's consoles show while a pod runs, kept with each live check's run to explain what happened. Everything the pod prints goes to its container's standard output: the gateway's `[codeman]` lines, and Ollama's, vLLM's and the generator servers' own, which the gateway passes on. The repository is public, and so are its runs' logs and artifacts to anyone signed in to GitHub, so nothing secret may reach them.
   - **Options:**
     - (a) **The gateway keeps its output and the check fetches it.** The gateway keeps the last lines of its standard output and error in memory, with the values it knows to be secret replaced (the run's tokens, the provider's and registry's credentials it holds); `GET /admin/log`, behind the admin API's credential as `/admin/status` is, serves them. Before the pod ends, the check fetches them, scrubs them again with the run's own secrets, and writes one file per pod; the workflow uploads them as an artifact kept a few days (`actions/upload-artifact`, pinned to a full SHA). One way for both providers, and Codeman decides what leaves the pod. It needs a new admin route, a CI change and a new action.
     - (b) **The providers' log APIs.** Salad's API lists a container's logs; whether Runpod's public API serves a pod's logs is unknown, its console being the only place seen so far. Two integrations, and the text comes unscrubbed by the gateway.
     - (c) **Only in the job's log, without an artifact:** the check prints the gateway's lines at the end of a failed check. Nothing new in CI, but the run's log grows and is as public.
   - **Recommendation:** (a), with the artifact uploaded for every live pod check, and the job's log keeping only the result lines.
   - **Answer (2026-12-11):** (a). The codenergy-dev organization already keeps its Actions' logs and artifacts 1 day; the upload says `retention-days: 1` too. `actions/upload-artifact` is already pinned at `043fb46` (v7.0.1) in Codeman's workflows: no new action (step 32).

27. **A Salad pod's way to running,** asked by the maintainer on 2026-12-11, during the second `generate` dispatch on Salad: its instance took 8 s to get a node, 10 min 16 s to download the image, and 1 min 40 s to start. Codeman waits 10 minutes for a node (`ALLOCATION_MINUTES`), after which the run falls back to the next profile; from `downloading` on, only the 25 minutes of `START_MINUTES` remain, for the image, the container, the gateway and the model, and their end says only that the pod was not ready. Salad lists each instance's state and, while it downloads, `pulling_progress` ([list instances](../web/salad/list-container-group-instances.md)), and bills only once it runs. A community node's network likely sets the download's pace.
   - **Answer (2026-12-11):** measure first (step 33): Codeman logs each change of the instance's state and the image's progress, and the check prints each phase's length. The rule for giving up on a node, and whether to move the instance to another node or fall back to the next profile, waits for the measures.
   - **Answer (2026-12-11, after the dispatch at `14c9093`):** Salad's advice: a node downloading for more than 2 minutes per GB of the image is reallocated to another ([stuck downloading](../web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-stuck-downloading)). The maintainer asked for at least 3 more nodes before giving up, since Salad bills no download and a GitHub run is not to be wasted (step 35).
28. **The generators crash on Salad,** found by the `generate` dispatch on Salad of 2026-12-11 at `2a79394`, the first of the generators on Salad: on a Community RTX 3090 Ti, vLLM served, slept and woke, but each generator server, diffusers' and TripoSR's, exited with `SIGSEGV` 2 to 6 s after it took its job, before any model ran. Salad's hosts run Windows with WSL2; vLLM said "Pinned memory is not available on this platform", and `nvidia-smi` gave no CUDA version, so the gateway could not check the generators' torch (CUDA 13.2) against the driver, while vLLM's image (CUDA 13.0) worked. Without a stack or the driver's version, the cause is unknown: the WSL2 driver's `libcuda`, the CUDA 13.2 runtime on that driver, or something the models' code does.
   - **Answer (2026-12-11):** diagnose first (step 34): the pod's log gets what it lacks, and the gateway checks the generators' GPU once before any job. Whether a host whose check crashes is the host's fault (`infrastructure`) or Codeman's waits for the diagnosis: if every Salad host crashes alike, calling it the host's would hide a defect.
   - **Diagnosis (2026-12-14),** from the dispatch on a Salad RTX 5090 at `7c32982`: both families' GPU check crashed in `torch._C._cuda_init()` (`torch/cuda/__init__.py`, line 616, `_lazy_init`), the CUDA driver's initialization, before any model; `nvidia-smi` gave neither the driver's version nor its CUDA version, so no version check could act. vLLM's torch (CUDA 13.0) used the same GPU. Both Salad hosts seen, Windows with WSL2, crashed alike; Runpod's Linux hosts never did. Likely cause: the WSL2 driver supports CUDA 13.0 or 13.1, and the generators' CUDA 13.2 runtime crashes on it instead of failing, where Linux's minor version compatibility lets it run; or the cu132 torch loads another `libcuda` than WSL's (`/usr/lib/wsl/lib`).
   - **Answer (2026-12-14):** measure the driver without torch (step 38): a failed GPU check also reads the driver's CUDA version through `libcuda` itself and names the `libcuda` loaded, beside vLLM's; when `nvidia-smi` gives none, that version decides the generators' check against `GENERATORS_MIN_CUDA` (13.0), before the generators install. The floor stays 13.0: Runpod's Linux hosts run the CUDA 13.2 torch on older drivers, by minor version compatibility, so a floor of 13.2 would refuse hosts that work; whether a WSL2 host with such a driver is refused waits for the measure too. The fix (torch for CUDA 13.0, two builds, or no generators on Salad) waits for that measure, and is a dependency change to approve.
29. **A Runpod pod's way to running,** asked by the maintainer on 2026-12-12: the measures and the slow node's rule of Salad (decisions 27, steps 33 and 35) matter on any GPU provider, Runpod's Community Cloud being crowd-sourced hosts too, and its Secure Cloud worth measuring alike. Runpod's pod goes `PROVISIONING`, `STARTING` and `RUNNING` once its container is healthy, gives the container's `startedAt` ([get a pod](../web/runpod/get-a-pod.md), [create a pod](../web/runpod/create-a-pod.md)), and streams the pod's container and system logs ([stream pod logs](../web/runpod/stream-pod-logs.md): `GET /v2/pods/{id}/logs`, Server-Sent Events, `source` `container` or `system`), but gives no image progress as a field. A pod cannot move to another host: another one is created instead, and Runpod bills from the creation, the image's pull included, so each slow host given up costs its minutes, where Salad's cost nothing.
   - **Answer (2026-12-12):** as on Salad, measure and act (step 36): Codeman logs the pod's states with their times, the check prints their lengths and keeps the pod's system log, and a pod still `STARTING` past the image's budget (2 minutes per GB) is terminated and created again on the same profile, at most 3 times, then `PodUnavailable`. The pace's cut waits until the system log shows whether it gives the pull's progress.
30. **The pod check on Salad,** found by the `generate` dispatch on Salad of 2026-12-14 at `0f0c69e`: step 35's reallocations worked, 4 RTX 3090 nodes in turn, but the check reached its 60 minutes 90 s after the last node's container started, before vLLM served; it printed no start line and kept no phase history, since a stop cuts the start short and the history is written only for a pod that never ran; its fetch of the pod's log got `503` from Salad's container gateway, which answers so while no ready instance takes the request ([troubleshooting](../web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-running-but-i-get-503-errors-with-the-container-gateway)). The same day, a dispatch on Salad with `gpu="NVIDIA GeForce RTX 5090"` was refused: "On Salad, the GPU type must be auto". The maintainer asked to always be able to choose the GPU, expecting the dearer GPUs' hosts to have better networks.
   - **Options:** (a) choose a GPU on Salad from the workflow's list, matched to Salad's classes by the GPU's model; (b) fix the check's records of a start; (c) let a Salad dispatch take up to 120 minutes, since vLLM's image alone may take 4 × 18 min 25 s on 4 nodes, which Salad does not bill; or keep 60 and accept that a dispatch with 3 reallocations never reaches the generators.
   - **Recommendation:** (a), (b) and (c), the cost cap (`max-usd`) unchanged.
   - **Answer (2026-12-14):** (a), (b) and (c) (step 37).
31. **The generators' CUDA runtime on WSL2,** found by the `generate` dispatch on a Salad RTX 5090 of 2026-12-14 at `0cf816b` (step 38's probe): the host's driver supports CUDA 13.5 (`libcuda.so.1`'s `cuDriverGetVersion` gave 13050, and `cuInit` passed); `nvidia-smi` printed WSL's header, `NVIDIA-SMI 620.73.04  KMD Version: 621.40  CUDA UMD Version: 13.5`, which Codeman's patterns do not read. vLLM's engine mapped WSL's `libcuda` (`/usr/lib/wsl/drivers/…/libcuda.so.1.1`, through `/usr/lib/x86_64-linux-gnu/libcuda.so.1`). Both families' torch 2.15.0+cu132 still crashed in `torch._C._cuda_init()`. So the driver is not too old. A public report matches: on WSL2, the CUDA 13.2 runtime crashes in `cuInit`/`cudaGetDeviceCount` (in `libnvidia-ptxjitcompiler`, through the WSL driver's bridge), while 13.0 and 13.1 run, on Blackwell GPUs and several driver versions; NVIDIA has not answered it ([NVIDIA/cuda-samples#433](https://github.com/NVIDIA/cuda-samples/issues/433), read 2026-12-14, community reports only). vLLM's own torch, on CUDA 13.0, runs on the same hosts. PyTorch publishes torch 2.15.0 for `cu132` and `cu134` only; the newest `cu130` build is torch 2.14.1 (PyTorch's index, read 2026-12-14).
   - **Options:**
     - (a) **One build on CUDA 13.0:** the generators' torch becomes 2.14.1+cu130 on every pod, as vLLM's runtime, which runs on Runpod and Salad; the `cpu` variant follows to 2.14.1. A dependency change: the locks are made again, audited (OSV.dev, licenses), and the CPU suite's generators group and a Runpod `generate` dispatch check them again.
     - (b) **Two builds:** cu130 on WSL2 hosts (WSL's `libcuda`), cu132 elsewhere: twice the locks, the checks and the downloads to keep.
     - (c) **torch 2.15.0+cu134:** a newer runtime, which the report says still crashes some programs on 13.5; unproven.
     - (d) **No generators on Salad:** a WSL2 host refuses the generators as the host's fault; Salad keeps serving models only.
   - **Recommendation:** (a): the one runtime seen working on both providers, one build to keep, and no loss on Runpod, where CUDA 13.0 covers every GPU Codeman uses, Blackwell included. With it, Codeman reads WSL's `nvidia-smi` header too.
   - **Answer (2026-12-14):** (a) (step 39).
32. **A Runpod pod's pull, unseen,** found by the Ollama `generate` dispatch on a Runpod RTX A5000 of 2026-12-14 at `ec704fc`: the first read of the pod, 1 s after its creation, already said it was running, so the check printed neither `provisioning_s` nor `starting_s`, and step 36's rule, which replaces a pod still `STARTING` past its image's budget, could never act. Runpod's system log tells the pull: each layer's `Downloading` and `Extracting`, `Pull complete`, then `start container …: begin` (here 72 s after the pod's creation and 3 s before the gateway listened); it gives no progress.
   - **Options:**
     - (a) **The gateway's first answer ends the start on Runpod:** a pod whose gateway has not answered past its image's budget is replaced, as step 36 meant; the check reads the system log's `Pull complete` and `start container` lines for the lengths.
     - (b) **The system log during the start:** Codeman reads it every minute while the pod starts, and the phases come from its lines; more calls to a stream with no progress in it.
     - (c) **Leave Runpod's rule as it is,** knowing that it never acts.
   - **Recommendation:** (a): one rule for any provider, on what the gateway itself tells.

### Changes that need approval

| Change | Kind | Decision | Status |
| --- | --- | --- | --- |
| `group`, `kind` and generator profiles in the settings | Public interface | 3, 4 | Approved 2026-12-08 |
| A pod's manifest in the registry, and the generators' resolution | Storage schema, additive | 2, 5 | Approved 2026-12-08 |
| `max-file-bytes` in a stage's contract | Public interface | 9 | Approved 2026-12-08 |
| New stages `image`, `video`, `audio`, `model-3d` and their labels | Public interface | 7 | Approved 2026-12-08 |
| diffusers, torch, transformers, `qwen-tts`, TripoSR's code and weights, `scikit-image`, `trimesh`, BiRefNet, `python-build-standalone` | Dependencies, on pods | 1, 2, 16 | Approved 2026-12-08, after step 2's audit |
| `download.pytorch.org` | New external service | 2 | Approved 2026-12-08 |
| OpenRouter's generation and models APIs, called with the task key | External service already in use, new APIs | 4, 8 | Approved 2026-12-08 |
| The `generators` profile and matrix group | CI | 11 | Approved 2026-12-08 |
| The `generate` pod check, and its cost | CI, money | 10 | Approved 2026-12-08 |
| OpenRouter generator profiles outside a group | Public interface | 12 | Approved 2026-12-08 |
| OpenRouter's output formats | Public interface | 14 | Approved 2026-12-08 |
| The OpenRouter `generate` check, and its cost | CI, money | 15 | Approved 2026-12-08 |
| TripoSR instead of TripoSG, with Codeman's patches | Dependency, on pods | 16 | Approved 2026-12-08 |
| An MP4, Opus and MP3 encoder: imageio-ffmpeg's FFmpeg, as a separate process | Dependency, on pods | 17 | Approved 2026-12-08 |
| `qwen-tts` without its pins, on transformers 5.24.1, if step 8's CPU test passes | Dependency, on pods | 18 | Approved 2026-12-08; replaced by `voxcpm` on 2026-12-09, the test having failed |
| `voxcpm` 2.0.3 and VoxCPM2's weights, without `voxcpm`'s declared tree, in diffusers' environment; a tiny random VoxCPM2 generated in the e2e build | Dependency, on pods; CI | 18, 11 | Approved 2026-12-09 |
| `ftfy` 6.3.1, which diffusers' Wan image-to-video requires | Dependency, on pods | 2 | Approved 2026-12-08 |
| `soxr` and libsndfile (LGPL), loaded as dynamic libraries through `librosa` and `soundfile` | Dependency, on pods | 18 | Approved 2026-12-08; still needed by `voxcpm` |
| vLLM's sleep mode by default, with `VLLM_SERVER_DEV_MODE=1` on the pod's loopback | Security setting, on pods | 6 | Approved 2026-12-10 |
| The `generate` check with Ollama, on Salad, at the server's defaults, and its new workflow inputs | CI, money | 10 | Approved 2026-12-10 |
| The pod check's cap at US$ 2 a run, and `max-usd` up to US$ 5 per dispatch | CI, money | 22 | Approved 2026-12-11 |
| vLLM's K/V cache capped in bytes on a pod whose services coexist | Pods' behavior | 21 | Approved 2026-12-11 |
| A group pod's host memory asked of Runpod (`minRamPerGpu`) and Salad | Pods' behavior | 23 | Approved 2026-12-11 |
| `GET /admin/log` on the pod's gateway, and the live pod checks' logs as an artifact kept 1 day | Public interface; CI; security | 26 | Approved 2026-12-11 |
| Salad's instance reallocation, up to 3 times a pod, with the start's deadlines restarted and the pod's own limit at 100 minutes from its creation or 25 from its container's start | Pods' behavior; external service already in use, new API | 27 | Approved 2026-12-11 |
| A Runpod pod's states measured, its system log read by the live pod checks, and a slow host's pod created again up to 3 times, each billed | Pods' behavior; external service already in use, new API; money | 29 | Approved 2026-12-12 |
| A GPU chosen for the pod check on Salad, and a Salad dispatch of up to 120 minutes, with the job's timeout to match | CI; runner minutes | 30 | Approved 2026-12-14 |
| The generators' torch 2.14.1, `+cu130` and `+cpu`, instead of 2.15.0 `+cu132` and `+cpu`, with the families' trees resolved and audited again | Dependencies, on pods | 31 | Approved 2026-12-14 |

## Steps

The steps run through to the end without stopping between them, as the maintainer asked on 2026-12-08; decision 6's vLLM mode is answered at step 13. Each step is committed on `features/multi-service-supervisor`, with lint, types and unit tests passing, and `dist/` rebuilt when `src/` changes. The e2e suite and the live checks run only when the maintainer decides.

1. **The remaining sources** in `docs/web/`: BiRefNet, `scikit-image`'s marching cubes, `trimesh`'s GLB export, PyTorch's wheel index, `python-build-standalone`'s latest release, and diffusers' Wan image-to-video. OpenRouter's pages are recorded (`ef8a9e6`). Done when the web documentation's tests pass. **Done** (this commit): [BiRefNet](../web/hugging-face/zhengpeng7-birefnet-at-e2bf8e4.md), [marching cubes](../web/scikit-image/scikit-image-src-skimage-measure-marching-cubes-lewiner-py-at-ee0a7a3.md), [GLB export](../web/trimesh/trimesh-trimesh-exchange-gltf-init-py-at-28802bd.md), [torch 2.15.0 on PyTorch's index](../web/pytorch/torch-2-15-0-on-pytorch-s-index.md) with its [tool](../web/tools/pytorch.md), [python-build-standalone 20261201](../web/python-build-standalone/python-build-standalone-20261201.md) and [Wan image-to-video](../web/diffusers/diffusers-src-diffusers-pipelines-wan-pipeline-wan-i2v-py-at-423ab90.md).
2. **The audit:** one row per dependency in [dependencies](../development/dependencies.md#audit-log), with version, license, maintainers, install scripts and transitive tree; the 3D patches listed. Done when the audit is written; the maintainer reads it at the handover (step 18). A finding that contradicts decision 1 or 2 (a non-permissive license, an unfixed advisory, an install script that cannot be avoided) stops the work and goes to the maintainer. **Done** (this commit): [generators on pods](../development/dependencies.md#generators-on-pods), with three findings that stopped the work, decisions 16 to 18, answered on 2026-12-08.
3. **Settings and groups** (decisions 4 and 12): **Done** (this commit).
   - `group` and `kind` keys;
   - a group's checks per provider: the same provider and account; on pods, the same `gpu`, `hosts`, `priority`, `pod-reuse` and `fit-margin`; on `runpod-serverless`, one model and no generator; on `openrouter`, decision 12's rule;
   - resolving, for a stage, its agent profile and its tool profiles.

   Details settled while building it, within decisions 4 and 12:
   - A profile of a group takes the provider of the group's first profile, and on a pod those five settings, when it does not set them, as decision 4's example needs (`painter` sets no provider).
   - The agent is the first `text` profile whose conditions hold; each kind's tool is the first generator profile of that kind whose conditions hold. A generator on a pod serves whatever agent the stage has; one on OpenRouter only the agents of its group (decision 12). A generator's counts do not raise the run's cap.
   - On a pod, a group's first profile is the primary engine, so it must be a `text` profile when the group has one.
   - Kinds are filled in before a stage is resolved (step 4), so a generator without `kind` never serves the agent.

   Done when unit tests cover each error, per provider, and a group's resolution on a pod and on OpenRouter.
4. **Kinds** (decision 3): the inference with its class table on pods, and from OpenRouter's model record on `openrouter`. Done when unit tests cover each inference path, a model with two kinds, an `audio`-only model by decision 13, and an unknown model. **Done** (this commit): `src/inference/kinds.ts`.
   - Before a pod exists, Ollama's capabilities are read from its registry as `/api/show` would list them: the config blob's `capabilities`, then the GGUF header's ([server/images.go](../web/ollama/server-images-go-at-v0-40-10.md#capabilities)).
   - **Wired** (decided for the maintainer on 2026-12-08, no new storage nor interface): `select`, a node's `start` and a team's `start` fill in, before they resolve a stage, the kinds of the profiles that may serve it (`Kinds`). **Done** (this commit).
     - Read: each profile without `kind` whose `stages` names the stage, count conditions aside since a batch or a team may take any count; on a pod, its group's other profiles too, which the same pod serves. In the list's order, each model once per job, 10 seconds per request. The kinds then travel in the node's context, with the layers.
     - No early stop once the agent is found: [fallback](../settings/profiles.md#fallback) makes every profile that may serve the stage a candidate for the agent's seat.
     - A lookup that fails stops the job with an error that names the profile and asks for `kind`.
     - The suggested shortcut, an ungrouped profile without `kind` that comes first for a stage without generators serving the agent unread, is unsound: whether the stage has generators is what the read tells, and that profile may be one. It is read. No request remains for the top level, a declared `kind`, Serverless, or a stage no profile serves.
     - OpenRouter's record needs no key: [its page](../web/openrouter/get-a-model-by-its-slug.md) names no `security` and no `401`, unlike the keyed [image job](../web/openrouter/create-an-image-generation-job.md), and the [Models API](../web/openrouter/models-api.md) calls the catalogs public. `select` gains no key.
     - The run's cap (`tasksPerRun`) is computed once the run's stages are read; a profile not read counts as a language model there and in the team-size warnings, which only warn.
     - The e2e fakes gain what the e2e build now reads, ahead of step 14: OpenRouter's record of a language model, and the Hub's `config.json`. Without a fake of Ollama's registry, Ollama models are language models in the e2e build.
5. **The group's pod** (decision 5): the manifest of services, one settings hash for the group, and the swap rule's capacity of one task. Done when registry and pod tests cover a group, its hash and a swapping pod. **Done** (this commit).
   - The agent's run settings list its pod group's generators, whatever their conditions; the inference choice carries them to `open-key`, and the pod's settings hash and document's `manifest` include them ([a group's pod](../inference/pods.md#a-groups-pod)).
   - A group on a pod has one language model: a second text profile with another `model` or `engine` is a settings error, since the pod has one primary engine.
   - Decision 6's rule (`servicesFit`): a generator without a measured peak swaps, so every group's pod takes one task until step 13 fills `GENERATOR_PEAKS`; a peak above the GPU's memory refuses the run before any pod.
   - A generator's pod of its own, and a group of generators only, need a second instance in the run: the tool's pod client (step 10) opens them.
6. **The generators' resolution** in `open-key`:
   - Python, the wheel lock of each family and the weights, by URL and SHA-256;
   - the release policy over the whole tree: minimum age, and OSV for PyPI.

   The manifest goes to the pod as a URL and a digest, within Salad's 1,000 characters per variable. Done when tests cover a lock that passes, one too young, one with an advisory, and a tampered digest. **Done** (this commit).
   - Resolved outside, verified inside (the investigation's decision 6): `scripts/lock-generators.ts` runs pip in Docker as step 2's audit did and lists the models' files on the Hub; its `generators/manifest.json` and `generators/locks/<family>-<variant>.json` are committed. `open-key` checks them on every run of a group's pod; it runs no pip.
   - Hosted as the gateway is: raw.githubusercontent.com at Codeman's commit, the SHA-256 from the action's checkout. No new storage or service. `CODEMAN_GENERATORS` carries the manifest's URL and SHA-256 and the served models; the manifest's SHA-256 is part of the pod settings, and the pod's `resolution` records it.
   - `open-key` reads each wheel's upload time and SHA-256 from PyPI's JSON API or PyTorch's index (`data-upload-time`), for both variants: the pod picks `cu132` or `cpu` (step 7). A SHA-256 its index does not serve, an index that does not answer, or another host blocks before OSV.dev. torch's builds go to OSV.dev as their release.
   - A family's helper model comes with it (BiRefNet with TripoSR). The weights and TripoSR's code are pinned by revision and SHA-256, not dated. `GENERATOR_EXCEPTIONS` is empty.
7. **The pod's third stage:** the gateway downloads and checks Python, the wheels and the weights in the background, and serves the primary meanwhile. Done when gateway tests refuse a tampered file, and the pod still serves its primary. **Done** (this commit): [the third stage](../inference/pods.md#the-third-stage), `src/gateway/generators.ts`; the gateway starts it with step 9's supervisor, which reports its state.
   - **The variant** comes from `nvidia-smi`: `cu132` when the driver supports CUDA 13.0 or newer, `cpu` when the pod has none. An older driver fails the generators, rather than run them on the CPU unseen.
   - **Every file by its SHA-256:** the manifest against `CODEMAN_GENERATORS`, each lock against the manifest, then Python, the variant's wheels, the models' files and the families' code, hashed as they are written. A file that differs is refused at once, never tried again, and deleted; nothing downloaded runs before its check. pip installs each family offline: `--no-index --no-deps --require-hashes --only-binary=:all:`.
   - **The server's code travels inside the gateway's bundle** (`scripts/build.ts`), which the bootstrap checks: no other download, and no other digest in the manifest or the pod's environment.
   - **A bare environment** for Python, pip and the servers: `PATH`, `HOME`, the libraries' path and NVIDIA's variables, never the pod's own, such as Runpod's key.
   - **What `open-key` adds** (no new storage): `CODEMAN_GENERATORS_SWAP`, its answer to decision 6 for the gateway; and the pod's disk, which grows by the models' files and 16 GB per family for its wheels (`FAMILY_DISK_GB`, an estimate until step 13 measures them).
   - The manifest's types and parsers moved to `src/inference/generator-manifest.ts`, and the kinds to `src/kinds.ts`, so that the gateway, which imports only Node's modules, imports neither the settings nor the release policy.
   - **Spot test** (Docker, `linux/amd64`, `node:24`, 4 CPUs, with real downloads for the tiny FLUX.2 klein): 85 files checked in 16 s, Python and the `diffusers` `cpu` lock installed offline in 62 s, 78 s in all, while the primary answered.
8. **The generator server,** in Python, with an adapter per family: diffusers (image, edit, video, music) with VoxCPM2 (speech) in its environment, and TripoSR with [its patches](../development/dependencies.md#triposrs-patches). Jobs are submitted and polled, and outputs are encoded in the formats of decision 9, video and compressed audio with imageio-ffmpeg's FFmpeg as a separate process (decision 17). Its first test, decision 18's with Qwen3-TTS, failed on 2026-12-08; VoxCPM2 replaced it (decision 18, revised). Done when it generates on CPU with the tiny checkpoints, a tiny random VoxCPM2 and TripoSR in Docker, and its tests pass. **Done** (this commit): [the generator server](../inference/generator-server.md), its interface for steps 7 and 9, and [its tests](../development/generator-server.md).
   - **One environment for diffusers and VoxCPM2** (decision 18, revised): `voxcpm`'s list resolved to the same versions as diffusers' where they meet, so the `diffusers` lock holds both (`94da920`), and one process serves image, video, music and speech.
   - **The process:** one per family, started by the gateway with the family's Python; it listens on a Unix socket or the loopback address only, and has no authentication of its own, since the gateway authorizes each job with the run token. Jobs run one at a time, are polled, fetched by ID and deleted; decision 8's caps hold on the server too. Models load at their first job, or with `--preload`; `POST /unload` or stopping the process frees them, for decision 6's swap.
   - **BiRefNet without `trust_remote_code`:** the server imports the pinned `birefnet.py` as a module of its own and reads its safetensors; it ran on CPU, so the tool need not require an alpha channel.
   - **TripoSR's patches** apply at run time, around the downloaded files, which keep their SHA-256; the server checks them against the manifest before it imports them. The marching cubes' stand-in reverses scikit-image's face winding, which the spot test showed inward otherwise.
   - **The e2e suite's speech:** `generators/server/tiny_voxcpm2.py` generates the tiny random VoxCPM2 from the pinned `config.json`, the same SHA-256 on every run with a seed; how the e2e manifest names it is step 15's. Music is the server's `--fake music`.
   - **Not verified:** the GPU path (bfloat16, CPU offload, the Wan pipelines' offload switching between text and image), the real FLUX.2 klein, Wan2.2 TI2V-5B, ACE-Step and VoxCPM2 weights in the server; step 13's live checks run them.
9. **The supervisor** in the gateway:
   - routes for jobs, under the run token;
   - a queue per service;
   - loading on demand, and coexisting or swapping by decision 6;
   - each job a request in the cost split.

   Done when gateway tests cover a job, a swap, a refused token and the split. **Done** (this commit): [the supervisor](../inference/pods.md#the-supervisor), `src/gateway/supervisor.ts`, and its [routes](../inference/self-hosted.md#generator-routes).
   - **Routes** under `/generators`, authorized as a run's completions: the state and models, a job's submission, its state, its output, and its deletion. Answers come at once; a job is polled.
   - **Checked before queued:** the generator server gained `POST /validate`, which checks a job as `POST /jobs` would, so a bad parameter never waits for, nor costs, a swap.
   - **The gateway keeps the outputs:** it copies a succeeded job's output, checks its size and SHA-256, and deletes it from the server. So a swap may stop a server, the surest way to free its GPU memory, without losing an output.
   - **Swapping:** the gateway's queue holds completions; once none is at the engine, the primary unloads, the jobs run one at a time, oldest first, each family's server stopping before another's job and every server that ran a job stopping after the last, then the primary loads again. Ollama unloads with `keep_alive: 0`. **vLLM stops and restarts** with the context it fitted, without a new fit: the plan sets no interim mode before step 13, and stopping needs neither vLLM's development endpoints nor a change to how vLLM starts.
   - **Coexisting:** each family's queue runs beside the primary; servers stay up.
   - Jobs wait for the primary's first start, whose fit a generator would distort.
   - **The split:** a job is a request of its run, processed from when it takes its place, its swap included, to its end; loading the primary again is idle time.
   - **Caps:** 24 MiB a request, 64 MiB an output, 4 jobs queued or running per run, 16 waiting per pod, 16 finished jobs per run kept for an hour, and a job's `timeout` plus 20 minutes. A family whose server stops 3 times in 30 minutes serves no more jobs.
   - **Spot test** (as step 7's): a 64 × 64 image through the routes on the real server, in a run whose services swap: succeeded in 7.4 s, model load included, its WebP checked by SHA-256. It found a race, fixed here: a swap stopped a server that had just started to check a job.
10. **The tool:** the MCP server and its bridge, `HarnessOptions` with several MCP servers, the pod client, and files written as the agent under the stage's `changes`. Done when tests cover each tool, a path outside `changes`, a team agent with both servers, and a run token that never reaches the jail. **Done** (this commit): [generator tools](../tasks/generator-tools.md), `src/tools/` and `src/mcp.ts`.
    - **Servers:** `HarnessOptions.mcp` lists them, and `directories` the chat's read-only paths. The chat and the tools share `mcp.ts`'s framing and one bridge, `/opt/codeman/mcp-bridge.mjs`. The tools' server is `media`: OpenCode names its tools `media_<tool>`.
    - **Which tools:** `resolveRun`'s `tools` travel in the task's context and a team agent's plan, each with `shared`, whether the agent's own instance serves it. Only an `implement` run gets tools.
    - **Files:** a path is checked with `apply`'s rules for the stage before the job and with its size after; the format is read from the bytes, and a path naming another gets the file's extension. Codeman writes with `dd` as the agent **in a jail of its own** (`writeAsAgentInJail`), not `writeAsAgent`, whose `tee` runs outside the jail and would follow a link the agent planted to a world-writable program. Sources are read with `copyLiveAgentFile`.
    - **Caps:** the generator server's ranges; 4 calls at once; a wait of 20 minutes, 30 for music and 60 for video, after which the job is deleted.
    - **A tool that cannot start** (its server, or its backend) is left out with a warning, and the stage goes on: only for stages whose tools are optional, such as preview and design. A media stage's agent job fails before the agent starts instead (step 12).
    - **A generator's pod of its own:** step 5 said this step's pod client opens it. Only `open-key` holds the GPU account's key, so the agent job cannot. Options were: (a) `open-key` opens a run on each such pod, passed encrypted as the agent's; (b) a settings error, which changes decision 4; (c) a warning, and the stage goes on without the tool. **Answer (2026-12-09): (a)**, done in step 10b; (c) was this step's interim.
10b. **The tools' own pods** (decision 4, answered 2026-12-09): `open-key` opens a run on the pod of each tool outside the agent's instance, `close-key` ends it, and `release-pod` releases the pod. Done when unit tests cover opening, encrypting, using, closing and releasing such a run, a failure to open it, the budget's split, and a team's agent. **Done** (this commit): [a tool's pod](../inference/pods.md#a-tools-pod), [tools' pods](../budget/budget.md#tools-pods).
    - **Which pod:** the tool's group's pod, whose hash is that group's agent runs' when its first profile is a language model; otherwise a pod of generators only: no engine (`CODEMAN_ENGINE=none`), `generators-only` in its hash, the Ollama image for its bootstrap, the profile's tasks as its capacity, and its generators swapping among themselves unless their measured peaks fit together. `select` and `start` put the pods in the `inference` choice (`tools`), with the kinds a media stage needs of them (`toolsNeed`).
    - **Budget:** each pod's run is a ledger run of its own, `<agent run>` with `tool.<n>` before the task, with the additive fields `agentRun` and `tools`. The agent's part of what remains is split evenly with its tools' pods, as a team's agents split theirs (`share`); the agent's reservation comes first. `close-key` closes every run, and `run-cost` is their sum.
    - **Opening:** the agent's instance and the tools' pods open at once. A pod's run that a budget refuses, or that cannot open, is recorded refused or failed and warns; the agent goes on without it. A media stage that needs it fails in `open-key`, which closes what it opened: a clear error, not a fallback, since `select` does not admit a task on its tools' pods' seats. Falling back to another tool profile is left out.
    - **Passing:** `tool-runs` (handles, URLs, profiles; no secret) and `encrypted-tool-keys` (the tokens, encrypted together); `close-key` gives `kept-tool-pods` to `release-pod`. The agent job decrypts and masks the tokens, and gives them to the tools' server only.
    - **The sweep** keeps the task's keep leases on other settings when the run opens tools' pods (`siblings`), as for a team's agent.
11. **The tool's OpenRouter client** (decisions 8 and 14): image and speech jobs, videos, the catalog checks, polling with its caps, downloads, the origin check, the formats, and the errors. Done when unit tests, on the shapes of `docs/web/openrouter/`, cover each kind, a failed and an expired job, a `5xx` at submit that is not resubmitted, a spent key (`402` and `403`), a URL off OpenRouter's origin, and that no signed URL reaches the agent. **Done** (this commit): `src/tools/openrouter.ts`, [generator tools](../tasks/generator-tools.md#how-a-tool-reaches-its-generator).
    - **Catalogs:** each tool is built, when the agent starts, from the model's entry in its kind's public catalog (`/api/v1/images/models`, `/videos/models`, `/audio/speech/models`), fetched without the key. The descriptors' shapes (`{ type: "enum", values }`, `{ type: "range", min, max }`; speech's under `output_modalities[].supported_parameters`) were read once from the public catalogs, as the pages describe them only in words. A model none of whose outputs is on decision 14's list (SVG only, raw PCM only), or that makes no video within the caps, serves no tool, with a warning.
    - **Caps:** a video at most 20 seconds and 1080p, the shortest duration and `720p` by default; an image at most the `2K` tier; waits of 20 minutes, 30 for video, without a cancel, which OpenRouter's pages do not offer.
    - **The origin** is HTTPS on `openrouter.ai` or a subdomain, for the jobs' regional hosts ("End-to-end workflow"). A keyed request follows redirects by hand, and one off the origin without the key.
    - **Step 14's fake** must serve the three catalogs in these shapes, and answer polling and download URLs on `https://openrouter.ai`, which the e2e build's `fetch` redirects to it.
12. **The stages:**
    - `stages/image.md`, `video.md`, `audio.md` and `model-3d.md`;
    - `max-file-bytes` in the contract;
    - the preview's link kinds;
    - the tools offered to preview and design when served.

    Done when tests cover the contracts, the limits and the links. **Done** (`5e5570b`): [media stages](../tasks/media-stages.md).
    - **Packaged stages:** each is unrouted, labelled `codeman:<stage>`, reports `done`, `skipped`, `partial` or `blocked`, and changes only its media by extension, at any depth (`*.webp`, …): a node's `changes` narrows them to a folder. Video and 3D also change images, for first frames and meshes' sources. `max-file-bytes` and `max-bytes`: 16 and 64 MiB for image and audio, 64 and 64 MiB for video and 3D.
    - **`max-file-bytes`** replaces the `max-file-bytes` setting for the stage, up to 64 MiB and at most the contract's `max-bytes`; a file of a built-in may lower it, as `max-bytes`. `apply`, the prompt, the fix pass and the tools all read it.
    - **No tool, no agent:** a media stage whose kinds (`audio`: speech or music) no shared tool profile serves fails its agent job before the harness is installed; one whose tools' server or backends offer none fails it once they start, before the agent runs. Other stages keep step 10's warning.
    - **Links:** the issue names a link's kind beside its size, `(video, 3.1 MB)`, for video, audio and 3D files; a media stage's report gets the preview's links, for the branch's files its paths allow, by their paths from the repository's root.
    - **Preview and design** get the tools by the profiles' rule already (step 3); their instructions now say when to use them: preview only for images that explain an idea, never for what can be photographed.
13. **The live checks** (decisions 10 and 15): the pod's `generate` check per kind and the swap measurements, and the OpenRouter check for image, video and speech. Done when unit tests cover them with the fake providers. The maintainer's dispatch records the measurements here, answers decision 6's vLLM mode, and fills the table of generators' peaks. **Done** (this commit): [the generate check](../development/e2e/suite.md#the-generate-check) and [the OpenRouter check](../development/e2e/openrouter-check.md).
    - **Measures:** the supervisor records each job's wait for the primary's unload, its family's server's start, its model's load (the generator server's `load_seconds`), its run, and the GPU's memory before it and at its peak, read with `nvidia-smi`; and the last swap's unload and load, with the memory after each. `/admin/status` lists them under `generators.measured`.
    - **vLLM's modes:** a pod setting no settings file names, `vllmSwap: "sleep"`, gives the pod `CODEMAN_VLLM_SWAP=sleep`; vLLM then starts with `--enable-sleep-mode` and `VLLM_SERVER_DEV_MODE=1`, and swaps with `/sleep?level=1` and `/wake_up` on the loopback. Without it, vLLM stops and starts again, as before.
    - **`generate`,** on Runpod only and on its 24 GB GPUs: one group's vLLM pod with the manifest's model of each kind asked (`generate-kinds`), in the swap mode asked (`vllm-swap`); one file per kind through the tools' pod client at cheap settings, its format checked from its bytes, then a chat that waits for vLLM. The maintainer dispatches it once per mode to compare them.
    - **The OpenRouter check** takes `CODEMAN_OPENROUTER_API_KEY` in the `E2E` environment (decision 15), an API key with a limit, not the management key: OpenRouter's limit then holds the US$ 1 cap, and the job holds no key that can create keys. It refuses a key whose remaining limit is above US$ 1. It reports each job's cost and whether the key's usage moved, and the codecs of the video's tracks.
    - **The workflow** gains `check=openrouter` and its job, and the inputs `generate-kinds`, `vllm-swap` and `openrouter-kinds`.
14. **The fake OpenRouter's generators** in `e2e/fakes/openrouter/`: **Done** (this commit): [the fake's generators](../development/e2e/fakes.md#the-services).
    - the model record, `GET /api/v1/model/{author}/{slug}`, and the catalogs the tool reads;
    - image and speech jobs, videos with their content route, each billed to its key, a video's hold counted against the key's limit while it runs;
    - a spent key's `403`, and a control API for each job's outcome and price.

    Done when the fake's tests cover each route, a failed job, a hold that reaches the limit, and the control API, and [fakes](../development/e2e/fakes.md) lists them.
    - **One model per kind,** `e2e/painter`, `e2e/director` and `e2e/narrator`; any other model's record stays a language model's. The tests drive the tool's own client through the e2e build's redirect.
    - **The holds** count against the key's limit for every request of the key, chat included; a spent key's job answers `403`, a video whose hold the limit cannot cover `402` ("Errors from `POST /api/v1/videos`").
    - **Signed links** are on `https://openrouter.ai/signed/`, the one origin the e2e build sends to the fake.
    - **Scenarios** set each kind's plan with `world.openrouter.jobs`; a cost of `remaining` spends the key, for step 15's spent key.
15. **The CPU e2e suite** (decision 11): the `generators` profile, its seed, its pod image and allowlist, and the workflow's matrix. **Done** (`954387f`, fixed in `b3e0ad8` and `05ebd2c`): the first run on GitHub Actions stopped every scenario at `select`, for a pipeline without a review node; after the fixes, the maintainer had the group run locally on 2026-12-10, where its 8 scenarios passed in 3 to 6 minutes each, about 40 in all. Scenarios:
    - an image stage that generates and edits;
    - a video from an image;
    - speech, with the tiny random VoxCPM2 generated in the build, and music;
    - a mesh, with the real TripoSR on CPU;
    - a group that swaps;
    - an OpenRouter group whose agent generates and edits an image, a video and speech on its one task key;
    - an OpenRouter run whose key is spent during a video;
    - from step 10b, an agent on OpenRouter using a generator on a pod of its own.

    Done when the scenarios pass locally, when the maintainer has them run.
    - **The downloads** go to a mirror fake, `e2e/fakes/mirror/`, which the e2e build reaches for PyPI's JSON API, PyTorch's index, the wheels' hosts and GitHub's downloads, and pods also for Hugging Face's files. Its volume holds pinned copies, each checked against the manifest and locks, and the indexes' pages as the real ones gave them. The jobs and pods still reach only fakes.
    - **New hosts for the suite's seeds only,** on the egress network: pypi.org, files.pythonhosted.org, download.pytorch.org, download-r2.pytorch.org, github.com with its release downloads, raw.githubusercontent.com, and huggingface.co with its file storage.
    - **The tiny random VoxCPM2** is made by a seed service without a network, `seed-tiny-voxcpm2`, not while an image is built: it needs the wheels the first seed downloads. It writes the e2e manifest, which the session puts in Codeman's checkout and on the fake GitHub.
    - **Music** is the server's `--fake music`, which the e2e pod images ask for through `CODEMAN_E2E_FAKE_GENERATORS`; the published build cannot.
    - **Ollama's registry** stays without a fake: an Ollama model is a language model in the e2e build, and the scenarios declare a pod generator's `kind`.
    - **Waiting for the third stage:** the scripted model's `mcp` step retries while the tool says the pod still prepares its generators.
    - **The OpenRouter scenarios** use a stage of the repository's own whose changes take images, video and speech, so one run's key serves the three tools.
    - **The host** must be linux/amd64: the generators' Python and wheels are x86-64 Linux's. Run it with `npm run test:e2e -- --profile=generators`, or on GitHub with `gh workflow run e2e.yml --ref features/multi-service-supervisor -f selectors=generators`; with no selectors, `generators` is one of the matrix's groups.
    - **The gateway's start for generators only** (`CODEMAN_ENGINE=none`) moved to `src/gateway/pod.ts`, with its unit tests.
16. **Security:** [secrets](../security/secrets.md) and [risks](../security/risks.md) say that the tool holds the task key outside the jail, sends it only to OpenRouter's origin, and keeps signed URLs from the agent. Done when the docs tests pass. **Done** (this commit): [risk 4's generator tools](../security/risks.md#generator-tools), [what runs the generators](../security/risks.md#what-runs-the-generators) and the generators' hosts under risk 7, OpenRouter's storage under risk 6, and the tools in the [overview's](../security/overview.md#trust-boundaries) boundaries.
17. **The docs:**
    - [profiles](../settings/profiles.md), [providers](../settings/providers.md), [pod engines](../settings/pod-engines.md) and [reference](../settings/reference.md);
    - [pods](../inference/pods.md), [self-hosted](../inference/self-hosted.md) and [OpenRouter](../inference/openrouter.md): its generators, their cost on the task key, and that their output is subject to OpenRouter's and the model provider's terms, and kept in OpenRouter's storage up to 24 hours;
    - [stages](../tasks/stages.md), [stage instructions](../tasks/stage-instructions.md), [preview](../tasks/preview.md) and [teams](../tasks/teams.md);
    - a page for the media stages, written at step 12;
    - [changes](../runs/changes.md), the [release policy](../security/release-policy.md), the [security overview](../security/overview.md), the [data layout](../backend/data-layout.md), the [glossary](../glossary.md) (group, kind, generator) and [upgrading](../installation/upgrading.md);
    - the e2e pages, and [docs/README.md](../README.md).

    Done when the docs tests pass. **Done** (this commit).
    - **The media stages** keep one shared page, [media stages](../tasks/media-stages.md): the four share their rules, links and failures, so a page per stage would repeat them; each stage's own text is its `stages/<stage>.md`.
    - **Per provider:** [providers](../settings/providers.md#generators-on-pods) lists the pods' models, licences, patches, disk and start; [OpenRouter](../inference/openrouter.md#generators) its kinds, cost, terms and retention. The glossary gained group, kind, generator, generator server, tool's pod and media stage; [upgrading](../installation/upgrading.md#generators-and-media-stages) an entry.
    - **Known limitations written down:** a tool's pod at its profile's `concurrency` refuses its tool, since `select` admits a task on the agent's seats only ([concurrency](../settings/profiles.md#concurrency)); an Ollama group's pod asks for no CUDA version, so on a host older than CUDA 13.0 its generators fail; a pod of generators only must have them ready within the 25 minutes a pod has to start, which a video's 34 GB may not leave on a slow host.
18. **Checks and handover:** `npm run check` passes and `dist/` is current. This plan lists the E2E workflow's parameters for the suite and the live checks. Done when both are written here. **Done** (this commit): `npm run check` passed on 2026-12-10 at `7ef2c03`, with `dist/` unchanged.
19. **vLLM sleeps by default** (decision 6's answer of 2026-12-10). A vLLM pod with generators starts with `--enable-sleep-mode` and `VLLM_SERVER_DEV_MODE=1`; the pod setting `vllmSwap` takes `restart` to force the old way, for the check. Before each swap, the gateway compares the memory the pod may still use (the lesser of the cgroup's room and `MemAvailable`) with vLLM's weights plus the generator's files, from the manifest, and a margin: when they do not fit, it stops vLLM instead, and says why. A failed sleep, a failed wake-up, or vLLM exiting while asleep falls back to stopping and starting it. `generators.measured` names each swap's way. Done when unit tests cover both ways, the memory rule and each fallback, and the docs say so. **Done** (this commit): [vLLM's sleep](../inference/pods.md#vllms-sleep), `vllmPrimary` in `src/gateway/vllm.ts` and `memoryRoom` in `src/gateway/host.ts`. vLLM's weights come from `open-key`'s sum on Hugging Face (`CODEMAN_VLLM_WEIGHTS_BYTES`), the margin is 2 GiB, and the settings' hash names `vllm-swap restart` only, so a pod that sets nothing keeps its hash. The check prints `vllm_swap_way`; its `vllm-swap` default stays `restart`, as the workflow's input.
20. **Hosts' CUDA** (decision 20): every refusal for a host's CUDA, vLLM's and the generators', names the host's version and the one needed, and reaches the run's log and the tool's answer as the host's fault. On Runpod, a group pod with generators asks for CUDA 13.0 or newer whatever its engine, which ends the limitation of Ollama group pods. Done when unit tests cover both engines and the docs drop the limitation. **Done** (this commit): `HostCudaTooOld` in `src/gateway/host.ts`, with `failureCode: host-cuda` in the gateway's status, `PodStartFailure.code`, and `503` `host_cuda` for the tool; [CUDA](../inference/pods.md#creating). Step 17's limitation of Ollama group pods is gone.
21. **The `generate` check, widened.**
    - `--generate-engine=vllm|ollama` (`generate-engine` in `e2e.yml`): the group pod's primary, `Qwen/Qwen2.5-0.5B-Instruct` or `qwen2.5:0.5b`. Ollama swaps with `keep_alive: 0`, and `vllm-swap` applies to vLLM only.
    - On Salad, through its adapter, on GPU classes of 24 GB or more. A host whose CUDA is too old ends the check as `infrastructure`, naming its version.
    - `--generate-settings=cheap|default` (`generate-settings`): `default` sends only the required parameters, so each generator runs at the server's defaults, the measure decision 19 needs; video at its 1,280 × 704 and 121 frames may need a 32 GB GPU, such as the RTX 5090, through `gpu`.
    - Done when unit tests cover each input and the workflow's tests pass; the maintainer then dispatches it.
    - **Done** (this commit): [the generate check](../development/e2e/suite.md#the-generate-check), with `generate-engine` and `generate-settings` in `e2e.yml`, and `vllm-swap` now `sleep` by default, as Codeman's. `vllm-swap` is ignored on Ollama (`vllm_swap=ignored`), so the workflow's default never refuses an Ollama dispatch. On Salad, the classes of 24 GB or more; a class whose `max_storage` is below the pod's disk creates no pod. A video at `default` ranks GPUs of 32 GB first: Runpod's `NVIDIA GeForce RTX 5090` and `NVIDIA RTX 5000 Ada Generation`, IDs read on Runpod's GPU types page on 2026-12-10, not yet in `docs/web/runpod/gpu-types.md`; an explicit `--gpu` takes them too, on Runpod only. A `host-cuda` failure ends the line as `infrastructure` on both providers. The run's 60 minutes and 1 USD stay.
22. **Docs and handover** for steps 19 to 21: the pages they change, and this plan's table of the workflow's parameters. **Done** (this commit): [the e2e suite's pod check](../development/e2e/suite.md#the-pod-check) and [the table below](#the-e2e-workflows-parameters), with the next dispatches.
23. **The check's fields and cap.** `vllm_load_s` becomes `engine_load_s`, which names the primary's load after a job whatever its engine; the measures already recorded here keep their old name. The pod check's cap becomes US$ 2 (decision 22). The workflow's `gpu` offers the RTX PRO 6000's IDs, from [GPU types](../web/runpod/gpu-types.md), refreshed on 2026-12-11. Done when the check's and the workflow's tests pass.
    - **Done** (this commit): `engine_load_s` in `e2e/live/check.ts` and [the generate check](../development/e2e/suite.md#the-generate-check); `MAX_RUN_USD` is 2 there, and the OpenRouter check's stays 1. `NVIDIA RTX PRO 6000 Blackwell Server Edition` and `Workstation Edition` (96 GB) are in `EXPLICIT_GPU_MEMORY_GB`, so in `GPU_TYPES` and the workflow's `gpu`, for an explicit `--gpu` only: `auto` never takes them. An explicit ID reads the catalog alone, with no cap on memory but `unfit`'s. The refusal of an unknown `--gpu` no longer lists the IDs, which outgrew a reason's 300 characters.
24. **The peaks at the server's defaults,** dispatched by the maintainer: every kind at `generate-settings=default`, on an RTX 5090 and on an RTX PRO 6000 Server Edition, the video in a dispatch of its own on each. Done when recorded in [What the checks measured](#what-the-checks-measured).
25. **The table filled** (decision 19): `GENERATOR_PEAKS` takes, for each model, the higher of step 24's two peaks plus a margin of 10% or 1 GiB, whichever is larger. Done when unit tests cover a pod that coexists and one that swaps with the real figures.
26. **vLLM's K/V cache when the services coexist** (decision 21): `open-key` gives the pod the generators' peaks' total, and the gateway starts vLLM with `--kv-cache-memory-bytes` set to its budget less its weights and that total, refusing the coexistence, and swapping instead, when that leaves less than the K/V cache's floor. Done when unit tests cover the arguments and the refusal, and the docs say so.
    - **Done** (this commit): [side by side](../inference/pods.md#side-by-side). `open-key` gives a coexisting pod `CODEMAN_GENERATORS_PEAK_BYTES`, the peaks' sum from `servicesFit`, which its hash and its key in the cache of fits name; a pod that swaps keeps both. vLLM starts with `--kv-cache-memory-bytes` = ⌈the GPU's total from `nvidia-smi` × `gpu-memory-utilization`⌉ − `CODEMAN_VLLM_WEIGHTS_BYTES` − the peaks; vLLM 0.32's cache config says the field, when set, ignores `gpu_memory_utilization`. `open-key` already refuses coexistence when its estimate shows the floor short; the gateway swaps instead (the supervisor's `swaps` set before the primary serves, vLLM restarted on its whole budget with sleep mode) when a figure is unknown, nothing is left, or the capped fit fails, such as below the floor, from vLLM's own measures in `prepareVllm`. Found on the way: Ollama was not safe either, since the gateway's fit takes the largest context the GPU holds; beside generators it starts with `OLLAMA_GPU_OVERHEAD` raised by the peaks, with the same fallback. A pod that falls back keeps the capacity `open-key` gave it. Unconfirmed on a GPU: the flag's spelling, from `EngineArgs`' kebab-case rule (the tuning page names `--kv-cache-memory`), and the gap between `nvidia-smi`'s total and the one vLLM reads.
27. **The side-by-side check:** when the `generate` check's pod coexists, each job runs while a chat is sent to the primary, and the line gives `swaps=false`, the chat's time during the job, and the GPU's peak against its memory. Dispatched by the maintainer on an RTX PRO 6000 after step 25. Done when unit tests cover it.
    - **Done** (this commit): [the generate check](../development/e2e/suite.md#the-generate-check) reads `generators.swaps` once the third stage is ready. When the services coexist, each job's line has `swaps=false`, `chat_during_job_s` and `chat_during_job_http_status`, for a chat sent once the gateway queued the job, and fails if it or the job does; when they swap, `swaps=true` and the chat after the job, as before. Both give `gpu_memory_mib`, the supervisor's `nvidia-smi` total (`generators.measured.gpu_total_mib`), else the catalog's. Unit tests run both on the fake Runpod, with test-only peaks.
28. **`max-usd`** (decision 22, revised): the pod check's `--max-usd` and the workflow's `max-usd` set one run's cost cap, 2 USD by default, above 0 and at most 5. **Done** (this commit).
29. **The host's memory** (decision 23).
    - **The need:** the largest generator's files of the pod, from the manifest, plus vLLM's weights when vLLM sleeps beside it, plus a margin; in GB, rounded up.
    - **Runpod:** the pod's creation sends `gpu.minRamPerGpu`, and Codeman's read of a GPU type's availability, and the check's, filter by `minRamPerGpu`, so that a GPU type without such hosts is skipped before a pod is created ([OpenAPI](../web/runpod/create-a-pod.md)).
    - **Salad:** the container group's memory is at least the need, within the class's limits; a class that cannot give it is skipped.
    - **The cause:** when a generator server dies by `SIGKILL` and the cgroup's `oom_kill` count rose, its jobs fail with "the host ran out of memory (its limit) while loading the model", code `host-memory`, the host's fault; the check ends such a line as `infrastructure`.
    - Done when unit tests cover the need, both providers' requests and filters, and the message, and the docs say so.
    - **Done** (this commit): [the host's memory](../inference/pods.md#the-hosts-memory). `hostMemoryGb` and `HOST_MEMORY_MARGIN_BYTES` (2 GiB, vLLM's sleep margin renamed) in `src/inference/generator-manifest.ts`, `podHostMemory` in `open-key`, which logs the need's parts; the settings' hash does not change, since the need derives from what it names. On Runpod, `gpu.minRamPerGpu` on creation, and `hostMemoryRoom` reads `availability` with `minRamPerGpu` and the CUDA floor before it, a profile unavailable without room; `cudaVersions` was not used, since the OpenAPI says the filter scopes the availability, not that it scopes `cudaVersions`. On Salad, `containerMemoryMb`: the container's memory is the need when above 32 GB, within `min_ram`/`max_ram` or 60 GB. The gateway reads `oom_kill` from cgroup v2's `memory.events`, else v1's `memory.oom_control`, before each generator server starts and after a `SIGKILL` or code 137: risen, the job fails with `hostMemoryText` and `error_code: host-memory`, and a family failed so answers `503` `host_memory`; otherwise the message leads with the signal and the server's last line. The check reads its GPU types with `minRamPerGpu` (or Salad's `max_ram`), counts those without room in `no_room`, prints `host_memory_gb` on `generate.gpu` and `generate.start`, and ends a `host-memory` job's line as `infrastructure` (`error=HostMemory`, `host_memory_limit_gib`). Unconfirmed on a pod: whether Runpod's `GB` is 10^9 or 2^30 bytes (asking in 10^9 is the safe side either way), and whether a Community Cloud host's container sees the OOM kill in its own cgroup's counter.
    - **Salad's memory in whole GB,** found by the `generate` dispatch on Salad of 2026-12-11 at `cfa075d`: Salad refused the container's 36,240 MB (38 GB) with `400` "Invalid RAM option" before creating anything, having taken its default 32,768 MB every time. Its docs give a range of 1 to 60 GB and ask the disk in whole GB; the container's memory is now rounded up to whole GB of 1,024 MB, 36,864 MB for 38 GB. **Done** (this commit). Unconfirmed until the next Salad dispatch: that whole GB is the rule, not a list of options.
30. **A GPU Ollama cannot use** (decision 24): when Ollama loads the model with no byte on the GPU (`size_vram` 0) although the model, with `OLLAMA_GPU_OVERHEAD`, is smaller than the GPU's memory, the pod's start fails as the host's fault, code `host-gpu`, naming the GPU and what `nvidia-smi` says of it, not as a fit to change. It reaches the gateway's status, `PodStartFailure.code` and the tool's answer as `host-cuda` does, and the check ends such a line as `infrastructure`. A model partly off the GPU keeps the fit's message. Done when unit tests cover both and the docs say so.
    - **Done** (this commit): [wholly on the GPU](../settings/ollama.md#wholly-on-the-gpu) and [CUDA and the host](../inference/pods.md#creating). After each load in `prepareOllama`, a placement with `size_vram` 0 and `size` above 0 reads the GPU once; `offGpu` in `src/gateway/fit.ts` finds the host at fault when `size` plus `OLLAMA_GPU_OVERHEAD` is below the GPU's memory: `nvidia-smi`'s total (`gpuMemoryTotal`), else `CODEMAN_GPU_MEMORY_GB` read as 10^9 bytes, the lesser reading; with neither, the fit's message stands. The start then fails at once with `HostGpuUnusable` (`HOST_GPU`, `host-gpu`) from `gpuRefusal` in `src/gateway/host.ts`, whose message names the model's size, the GPU's, and what `hostGpu` read of `nvidia-smi` (name, driver, CUDA, memory) or its error, cut to 120 characters; `nvidiaSmiOutput` now keeps the first error when the WSL fallback is absent, and `driverCudaVersion` moved to `host.ts`. `hostFaultCode` sets the gateway's `failureCode`, which `PodStartFailure.code` already carried whatever its value. The tool's answer is unchanged: as vLLM's `host-cuda`, `host-gpu` fails the primary's start, before any job, and the supervisor never sees it. The check ends `generate.start` as `infrastructure` with `error=HostGpuUnusable`, and so do the `ollama` and `vllm` checks' `<engine>.start` for either fault of the host, which they printed as `fail` before. Unconfirmed on a pod: what a faulty host's `nvidia-smi` says, since the dispatch of 2026-12-11 predates the read; when it gives no total, the provider's GB decide.
31. **The engine's first prompt, measured** (decision 25): once the third stage is ready and before any job, the `generate` check sends one chat to the primary and prints `generate.warm` with its `chat_s`; it fails the check if the chat does. Done when unit tests cover it. **Done** (this commit): [the generate check](../development/e2e/suite.md#the-generate-check).
32. **The pods' logs** (decision 26).
    - **The gateway:** it keeps the last lines of its standard output and error in memory, its own and those of the processes it passes on, bounded in lines and bytes, each value it holds as a secret replaced before it is kept. `GET /admin/log`, behind the admin API's credential as `/admin/status`, serves them as text.
    - **The check:** before each pod ends, every live pod check fetches its log, replaces the run's own secrets again, and writes one file per pod under a directory the workflow names; a log it cannot fetch writes why. The job's log keeps only the result lines.
    - **The workflow:** `e2e.yml` uploads the directory with `actions/upload-artifact` at `043fb46`, `retention-days: 1`, even when the check fails, and only for the pod checks.
    - Done when unit tests cover the buffer's bounds, the scrubbing on both sides, the route's credential, the check's file, and the workflow's step, and the docs say so.
    - **Done** (`db671e7`): [the pod's log](../inference/pods.md#the-pods-log) and [the pods' logs](../development/e2e/suite.md#the-pods-logs). `PodLog` in `src/gateway/log.ts` wraps the gateway's `process.stdout` and `process.stderr` writes, the one place its own lines and those of vLLM, the generator servers and pip pass through; Ollama, started with `stdio: "inherit"` before, now gets pipes passed on the same way. It keeps the last 5,000 lines, 4 MiB, 8,192 characters a line, a progress bar's last state, each line with its time, and replaces with `[redacted]` the pod's `RUNPOD_API_KEY`, `CODEMAN_ADMIN_SHA256`, `CODEMAN_NONCE`, any variable named as a key, token, password, secret or credentials, each run token's hash at its start, and each admin or run token once it matched a request, before a line is kept and again when served; a line cut while being written never keeps part of a secret. `GET /admin/log` serves it as `text/plain; charset=utf-8` after the admin credential's check, as `/admin/status`, and `404` outside a pod. The check's `--logs-dir` (`CODEMAN_POD_CHECK_LOGS_DIR`) makes `TrackedPods` fetch each of its pods' log once, before its termination, whichever path terminates it, scrub it with `Report.scrub` (every hidden value, now with any variable of the check's environment named as a secret), and write `<check>-<rank>.log`, mode 600, or one line saying why; it prints only `<check>.log` with the file and its line count. The tests run every Runpod and Salad case with a logs directory and check that no file shows a fake's secret. `e2e.yml` sets the directory in `$RUNNER_TEMP` for the check's step and uploads it after the cleanup, `if: always()`, as `pod-logs-attempt-<attempt>`, `retention-days: 1`. Unconfirmed on a pod: that nothing the engines print bypasses the gateway's output, such as a library writing to the file descriptor directly; how large a real log grows within its bounds; and the upload's behaviour on a cancelled run.
    - **Ollama without the pod's Runpod key,** asked by the maintainer on 2026-12-11: `ollamaServeEnvironment` drops `RUNPOD_API_KEY`, as `vllmServeEnvironment` does; the generators' servers already run with a bare environment. **Done** (this commit): [Ollama's settings](../settings/ollama.md).
33. **A Salad pod's phases, measured** (decision 27).
    - **Codeman:** while it waits for a Salad pod, it logs each change of its instance's state (`allocating`, `downloading`, `creating`, `running`, `stopping`) with the seconds since the group's creation, and the image's `pulling_progress` at each read while it downloads, at most once a minute or each 10 points. When the start fails, its message names the phase it ended in. No deadline or decision changes.
    - **The check:** the start line of every pod check on Salad gives each phase's length: `allocating_s`, `downloading_s`, `creating_s` (to `running`), then `serve_s` as now; and the last `pulling_progress` seen when it failed while downloading.
    - Done when unit tests cover the log, the fields and a failure in each phase, and the docs say so.
    - **Done** (this commit): [a Salad pod's phases](../inference/pods.md#a-salad-pods-phases) and [the check's phases](../development/e2e/suite.md#on-salad). `Pod` gains `phase`, `phaseSince` and `pullingProgress`; Salad's `get` fills them from a starting group's instances, the one furthest on its way, with `update_time` and `pulling_progress` ([list instances](../web/salad/list-container-group-instances.md)), and a running group says `running` without reading them again; Runpod fills none. `PodPhases` in `src/inference/gpu.ts` is the one place that reads them: `waitUntilReady` gives its lines to `open-key`'s log ("Pod … is downloading its image, 8 s after its creation."; "Pod … has pulled 42% of its image, 6 min 10 s after its creation.", at most once a minute unless it gained 10 points), and ends a timed-out, failed or vanished start with the phase ("… was not ready within 25 minutes: it was still downloading its image (63%)."). `PodUnavailable`, its message and both deadlines are unchanged. The check's `TrackedPods` keeps a `PodPhases` per pod from the same reads, a running group's start taken from the running instance's `update_time` that its cost reads, and every `<check>.start` line on Salad, passed, failed or unavailable, gives `allocating_s`, `downloading_s` and `creating_s`, and `pulling_progress` for a start that ended while downloading; the `failure` reason's match of `Pod … is failed` takes the longer message. The fake Salad takes a timeline of instance states. Unconfirmed on a pod: whether a real instance's `update_time` moves with each state as the docs say, whether `pulling_progress` is reported often enough to log every 10 points, and whether a starting group always lists an `allocating` instance before it gets a node, without which `allocating_s` is left out of an unavailable start.
    - **`pulling_progress` is a fraction,** found by the `generate` dispatch on Salad of 2026-12-11 at `14c9093`: Salad's API said `0.24` when the maintainer had watched its console pass about 19%, though its docs call it a percentage ([list instances](../web/salad/list-container-group-instances.md)). Codeman reads it as a fraction from 0 to 1 and says it as a percentage (24%), in its log, its messages and the check's `pulling_progress`, which becomes a percentage too. **Done** (this commit): [a Salad pod's phases](../inference/pods.md#a-salad-pods-phases) and [the check's phases](../development/e2e/suite.md#on-salad). `instancePhase` in `src/inference/salad.ts` gives `Pod.pullingProgress` as a percentage to a tenth of a point, `pulling_progress` times 100 rounded and kept within 0 to 100, so `PodPhases`'s 10 points, log lines and messages are unchanged; the check's `pulling_progress` is in whole points as the log's (`wholePercent`), and the fake Salad's timeline gives fractions. Unconfirmed on a pod: how many decimals Salad's fraction has, and that its console and its API agree when read at the same time.
    - **The check's history of the phases,** asked by the maintainer on 2026-12-11: the file of a pod that never ran lists each read's time since the group's creation, its phase and its progress, a read that changed nothing left out, so a slow download and a stalled one tell apart; and the `<check>.start` line's `reason` keeps the phase the start ended in ("The pod did not serve within 25 minutes: it was still downloading its image (24%)."). **Done** (this commit): [the pods' logs](../development/e2e/suite.md#the-pods-logs). `PodPhases.history` keeps each read that changed the phase, or the progress in whole points, timed from the creation, at most 200, the first 100 and the last 100 with a line counting those left out; `TrackedPods`'s file of a pod that never ran lists them under its first line, scrubbed as before (`6 min 10 s  downloading 12%`). `failure`'s reason keeps the phase after "was not ready within … minutes", "is failed" or "no longer exists", matched as words and a percentage only, the pod's ID before it left out, and the report's `reason` takes `%`.
34. **The generators' crash, diagnosed** (decision 28). No deadline, setting or result's meaning changes.
    - **A crash's stack:** each generator server starts with Python's `faulthandler` on (`-X faulthandler`, since `-I` ignores `PYTHONFAULTHANDLER`), so a `SIGSEGV` prints the Python stack of each thread to its standard error: in the pod's log, and in the last lines the job's error quotes.
    - **The driver in the log:** the gateway logs once what `nvidia-smi` says of the driver: its driver version and CUDA version, and that it gave no CUDA version when it gave none.
    - **The generators' GPU, checked:** once the third stage has installed the generators, and before their first server starts, the gateway runs each family's Python, isolated as its server, on a tiny CUDA operation (`torch.zeros(1, device="cuda")`, then `torch.cuda.synchronize()`), with a timeout, and logs its result. A check that fails or crashes makes that family serve no jobs, with a message that names the family, the exit or signal, the driver's versions and the check's last lines, as a server that stopped too often does; the start of the pod and its primary engine go on.
    - **A pod that never ran:** the check does not fetch the log of a pod that got no machine; its file says so.
    - Done when unit tests cover the server's command, the driver's line, the GPU check's pass, failure, crash and timeout, and the check's file, and the docs say so.
    - **Done** (this commit): [the generator server's start](../inference/generator-server.md#starting-and-stopping), [CUDA and the host](../inference/pods.md#creating), [the generators' GPU check](../inference/pods.md#the-generators-gpu-check) and [the pods' logs](../development/e2e/suite.md#the-pods-logs). `familyCommand` starts the server with `-X faulthandler -I`. `startFamily` keeps a server's output with `keptLines`, the last 40 lines or, once a line holds "Fatal Python error:", every line from it, up to 400; `outputExcerpt` quotes, in the reason a job's error and the family's retirement carry, the fault and the crashed thread's last 4 calls, the most recent first, each path from its `site-packages/` on, else the last 3 lines as before. The gateway reads `nvidia-smi` once (`readOnce` in `src/gateway/host.ts`) for its line on the driver, `checkDriverCuda`, `generatorVariant` and Ollama's `hostGpu`, and logs `driverLine(driverVersions(…))`: "The host's driver is 581.57, for CUDA 13.0." or "The host's driver is 581.57; nvidia-smi gave no CUDA version."; a failed read logs no line of its own, and vLLM's "Could not read the driver's CUDA version (…); starting vLLM anyway." stays. `checkDriverCuda` no longer logs "The host's driver supports CUDA …" or "The driver reported no CUDA version; starting vLLM anyway.", which the line replaces; its refusal is unchanged. After "Generators: ready after N minutes." and before `Supervisor.ready`, a `cu132` pod runs `checkGeneratorsGpu`: each served family's Python, one after the other, with `-X faulthandler -I -c` on `GPU_CHECK_CODE` (`torch.zeros(1, device="cuda")`, `torch.cuda.synchronize()`, then torch's version, its CUDA and the GPU's name), `bareEnvironment` of the generators' home, and a 120 s timeout (`GPU_CHECK_MS`), through an injectable `CheckRun` whose default, `spawnCheck`, runs it in its own process group, its output in the pod's log, and kills the group at the timeout. A pass logs "Generators: the diffusers family's torch 2.11.0+cu132 (CUDA 13.2) runs on the GPU …"; an exit code, a signal or a timeout gives "its GPU check exited with SIGSEGV (nvidia-smi: driver 581.57, no CUDA version): <excerpt>", which `Supervisor.retire`, now shared with a server that stopped 3 times, logs as "The diffusers generators serve no more jobs: …" and answers jobs with `503` "The diffusers generators failed: …", without a marker. The fake generator server gains a `segfault` prompt. `PodPhases` gains `ran`; `TrackedPods.#keepLog` fetches nothing for a pod whose phases are known and never showed `running`, writes "This pod never ran: it got no machine." or "This pod never ran: it was last seen downloading its image (63%).", and prints `<check>.log result=unavailable file=<file> reason=never-ran`. Unconfirmed on a pod: what Salad's `nvidia-smi` gives for the driver's version under WSL2, whether `faulthandler` gets to print before the process dies there, and whether the GPU check reproduces the servers' `SIGSEGV`, which runs before any model and so tells torch's CUDA start from the models' code.
35. **A slow node, reallocated** (decision 27).
    - **The budget:** each pod image's compressed size, for `linux/amd64`, is recorded beside its digest in `src/inference/images.ts`, from its page in `docs/web/docker-hub/` (vLLM 0.32.0: 9.21 GB; Ollama 0.40.10: 3.37 GB). A node may download for 2 minutes per GB of it (about 18 and 7 minutes).
    - **The rule:** while a Salad pod's instance downloads, Codeman reallocates it ([reallocate an instance](../web/salad/reallocate-container-group-instance.md), saved first) when it has downloaded for the whole budget, or earlier, once it has downloaded for 5 minutes, when its pace so far would take more than twice the budget. At most 3 reallocations a pod, so 4 nodes; after the last, a start that would reallocate again ends as `PodUnavailable`, which falls back to the next profile.
    - **The deadlines:** `ALLOCATION_MINUTES` and `START_MINUTES` count again from each reallocation, Salad billing nothing before `running`.
    - **What it says:** Codeman logs each reallocation, with the node's number, its progress, the time it took and the pace's estimate against the budget; the check's start line on Salad gives `reallocations`, its history of the phases lists them, and a start that ran out of nodes is `unavailable`, which moves the check to its next pod. Runpod does not change.
    - Done when unit tests cover the budget, both cuts, a reallocated node that then serves, the last node's `PodUnavailable`, the restarted deadlines and the check's fields, and the docs say so.
    - **The pod's own limit,** approved by the maintainer on 2026-12-11: a Salad pod's gateway ends itself when it does not serve by `CODEMAN_START_BY`, now its creation plus 100 minutes (4 nodes of 25), or within 25 minutes of its container's start (`CODEMAN_START_WITHIN_MINUTES`), when Salad starts billing; so a pod Codeman lost bills no longer than before. A task that joined a starting pod restarts its own deadlines each time it sees the pod back at `allocating`, at most 3 times; only the pod's creator moves it.
    - **Done** (this commit): [a slow node](../inference/pods.md#a-slow-node) and [slow nodes in the check](../development/e2e/suite.md#on-salad). `EngineRelease.compressedBytes` gives each pinned image's size beside its digest, `imageBytes` reads it, and `downloadBudgetMs` gives 2 minutes per GB: 18 min 25 s for vLLM, 6 min 44 s for Ollama. `PodHost.reallocate`, optional, is Salad's alone: it lists the group's instances and posts `…/instances/{id}/reallocate` for the one in `downloading`, false when none is; its error says `Salad POST .../reallocate failed with …`, without the path. `SlowNodes` in `src/inference/gpu.ts` decides, from each read and the given clock: a node's download starts at the read that first shows it, or its `phaseSince`, and never before the last move; a progress Salad does not give leaves the budget alone to judge. `waitUntilReady` takes `nodes`: the creator's wait moves the pod and logs "Pod … moves to another node (2 of 4): it pulled 4% of its image in 5 min, a pace of 2 h 5 min for 9.2 GB, over twice the 18 min 25 s allowed." (or "…, past the 18 min 25 s allowed for 9.2 GB." for the budget, ": no progress, against …" at 0%), and after 3 moves throws `PodUnavailable` "Pod … found no node that downloads its image fast enough: 4 nodes, the last at 12% after 5 min."; a refused move logs "Pod … could not move to another node, and keeps downloading on this one: …" and waits a minute. `START_MINUTES` and `ALLOCATION_MINUTES` count again from each move, and their messages then say "… of its last move to another node". Two choices beyond the step: a task that joined the starting pod counts its own deadlines again when its reads show the pod back to `allocating`, 3 times at most, since its allocation deadline from the creation would otherwise end its wait at the first move; and a Salad pod's `CODEMAN_START_BY` is 100 minutes after its creation (`startByMinutes`, 4 times 25), the latest `open-key`'s deadline can reach, since the gateway terminates a container that starts after its limit; beside it, `CODEMAN_START_WITHIN_MINUTES` (25, Salad only) makes the gateway end itself when it does not serve within 25 minutes of its own start (`PodPolicy.startWithinMs` and `startedAt`, read once at the gateway's start), with "the model was not served within 25 minutes of the container's start"; a value that is not a positive number stops the gateway, as the idle limits do. Runpod gets neither. `PodPhases` adds each phase's lengths over the nodes, a pod back to `allocating` ending the phase it was in, and its history lists `reallocated (node 2 of 4)`; `NodeWatch` counts only the machines where the container was created or ran, so a node the pod only downloaded on is no lost node, for the cost and for `infrastructure`. The check's `TrackedPods` records each move, and every start line on Salad gives `reallocations`. The fake Salad answers the reallocation with 202 (or `reallocateStatus`) and takes a timeline per node (`nodes`). Unconfirmed on a pod: whether a reallocated instance keeps its ID, whether Salad lists it as `allocating` before its next node or straight as `downloading`, whether its `update_time` and `pulling_progress` restart on the next node, and whether Salad avoids the node it left.
36. **A Runpod pod's way to running** (decision 29).
    - **The states:** Runpod's `get` fills the pod's phase from its `status` (`PROVISIONING`, `STARTING`, `RUNNING`) and, once it runs, `startedAt`; `PodPhases` logs and times them as Salad's, in Runpod's terms, with no progress.
    - **The check:** every `<check>.start` line on Runpod gives each state's length, as on Salad; before each Runpod pod ends, the check also reads its system log (`source=system`, the last lines, with a timeout) and adds it to the pod's file, scrubbed as the gateway's log is, so a pod that never ran still shows its pull, and a later step can tell whether it gives the pull's progress.
    - **A slow host:** a pod still `STARTING` past the image's budget (2 minutes per GB, step 35) is terminated, and another created on the same profile and its GPU type, at most 3 times, then `PodUnavailable`, which falls back to the next profile. The deadlines count again from each new pod, whose own `CODEMAN_START_BY` is set at its creation. Each pod given up is costed to the run like any other: its billed minutes reach the run's cost, the check's `cost_usd` included.
    - **What it says:** Codeman logs each new pod with its number, the state and the time it gave up at; the check's start line on Runpod gives `replacements`, and its history lists them. Salad does not change.
    - Done when unit tests cover the states, the system log's file, both a replaced pod that then serves and the last one's `PodUnavailable`, the cost of the pods given up, and the docs say so.
    - **Done** (this commit): [a Runpod pod's states](../inference/pods.md#a-runpod-pods-states), [a slow Runpod host](../inference/pods.md#a-slow-runpod-host) and [the check on Runpod](../development/e2e/suite.md#on-runpod). Runpod's `get` maps `PROVISIONING` to `allocating`, `STARTING` to `downloading` and, once `startedAt` is set (OpenAPI: a date-time or `null`, now in [get a pod](../web/runpod/get-a-pod.md)), to `running`, with `phaseSince` from `createdAt` and `startedAt`. `PodHost.phaseWords` gives `PodPhases` each provider's order and words (`RUNPOD_PHASE_WORDS`: "Pod … is provisioning, …", "… is starting (pulling its image and starting its container), …"; Salad's unchanged), and `PodHost.replacesSlowPods`, Runpod's alone, turns the rule on. `SlowNodes` with `kind` `host` logs "Pod … is replaced by a new pod (2 of 4): it was still starting after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB." and, after 3 replacements, throws `PodUnavailable` "Pod … found no host that starts its image fast enough: 4 pods, the last still starting after 6 min 50 s."; a failed creation logs "Pod … could not be replaced, and keeps starting: …" and waits a minute. `waitUntilReady`'s `nodes.replace` creates the next pod, then retires the old one, and the deadlines count from the new pod; `#launch` builds the pod's spec at each creation, so each pod has its own `CODEMAN_START_BY`. In `PodInference.#create`, the replacement sets the registry's document back to `creating` (`PodRegistry.replacing`, which keeps its pod, leases and seats), creates the new pod, registers it, then terminates the old one with the warning "Terminated pod …: it was still starting after …; pod … replaces it; it cost about US$ 0.22."; the sweep spares every pod of a document being created. Choices beyond the step: a task that joined the pod follows its creator's replacement (`nodes.follow`: the document, serving, names another pod), logs "Pod … was replaced by pod …; waiting for it." and counts its deadlines again from the new pod, 3 times at most; and the pods given up are not added to the run's cost, which counts from the serving pod: each is recorded as untracked pod time in the organization's month, on the record `<nonce>-<pod ID>` ([spend](../budget/spend.md)), since adding them to the run would also have to pass through the share meter and the run's limit. The check's `cost_usd` adds them, as `replaced_cost_usd`, and `pods_cost_usd` counts every pod. Every Runpod start line gives `provisioning_s`, `starting_s` and `replacements`, the lengths added over the start's pods; `TrackedPods` keeps each pod's own phases and marks the one given up `replaced (pod 2 of 4)`. Before each Runpod pod ends, `RunpodPods.podLog` reads `GET /v2/pods/{id}/logs?source=system&tail=500` until 2 s idle or 15 s, then cancels the stream; the check writes it, scrubbed, after the gateway's log or the never-ran history, leaves out each line that looks like an environment variable or a key (Runpod's pod-scoped key is unknown to the check), counts them, writes one line when the read fails, and gives `system_lines`. The fake Runpod takes a timeline of states (`runpodStates`) and serves a system log (`systemLog`). Unconfirmed on a pod: what Runpod's system log prints during a pull, and whether it gives the pull's progress; whether `startedAt` stays `null` while `STARTING` and is set as the container starts, which the `starting` state's end relies on; whether a pod is seen `PROVISIONING` at all; whether a new pod lands on another host; and whether the filter of environment lines leaves out lines worth keeping, or keeps one that holds a key.

37. **The pod check on Salad** (decision 30).
    - **A chosen GPU:** on Salad, `gpu` takes the workflow's list too; the check takes the Salad classes of that GPU's model, such as `RTX 5090 (32 GB)` for `NVIDIA GeForce RTX 5090`, and says so before any pod when Salad lists none. The `generate.gpu` line names the classes.
    - **A start's records:** the phase history goes to every pod's file, whether it ran or not; a start that the run's stop cuts short still prints its start line, with the phases so far; a log fetch answered `503` right after the pod became ready is tried again for a short while.
    - **The time:** on Salad, `max-minutes` up to 120, and the job's `timeout-minutes` to match; Runpod keeps 60.
    - Done when unit tests cover each, `e2e.yml`'s description of `gpu` says so, and the docs say so.
    - **Done** (this commit): [the check on Salad](../development/e2e/suite.md#on-salad), its [options](../development/e2e/suite.md#run-it), [from the workflow](../development/e2e/suite.md#from-the-workflow) and [the pods' logs](../development/e2e/suite.md#the-pods-logs). `parseInputs` takes any ID of `GPU_TYPES` on Salad; `saladProvider` gets it, and `gpuModel` makes both names a model (the ID without `NVIDIA` and `GeForce`, the class's name before ` (`, lower case, single spaces), so that only equal models match: `RTX 3090` never takes `RTX 3090 Ti`. A chosen GPU keeps no memory floor or ceiling, as on Runpod, and keeps the AMD exclusion, the host memory's room and the cap; `unfit`'s 48 GB limit still applies to both providers. When no class matches, `NoGpuClass` makes `<check>.gpu result=fail reason="Salad lists no GPU class for NVIDIA L4."`, before any pod and any availability read, `fail` rather than `unavailable` since Salad's list of classes does not change with room; otherwise the line adds `classes`, the names read. The failed, unavailable and stopped start lines now share `attemptFields` (engine, model, `settings` for `generate`, attempt, GPU, pods, phases), so the unavailable line gains `model`; `startPod` sets `Context.starting` while an attempt runs, and the run's stop prints `<check>.start result=stopped` with the phases so far before `<check> result=stopped`. Every pod's file now has its history after the gateway's log or the line that says why there is none, under the never-ran case's heading, and before Runpod's system log. A `503` from `GET /admin/log`, on either provider, is asked again every 10 s, 6 times at most and within a minute of the first answer (`LOG_RETRY_MS`, `LOG_RETRIES`); the file then says "answered 503, asked 7 times 10 s apart". The max minutes are 120 on Salad (`SALAD_MINUTES`), by default and at most, since the workflow has no input for them, and 60 on Runpod; the pod job's step stops at 130 minutes and the job at 145 (`e2e/workflow.test.ts` holds both against `SALAD_MINUTES`); the `max-usd` input's description names both max minutes. Unconfirmed: which IDs of `GPU_TYPES` Salad has a class of under the name `gpuModel` expects (the fake's classes follow the names seen so far, such as `RTX 3090 (24 GB)`), whether a minute of retries outlasts Salad's `503` right after an instance becomes ready, and a 120-minute run on GitHub.

38. **The driver without torch, and two fixes** (decisions 28 and 27).
    - **The driver's CUDA:** before the generators install, the gateway reads the driver's CUDA version with a small Python `ctypes` probe, no torch: `libcuda.so.1`'s `cuInit(0)` and `cuDriverGetVersion`, and the path of the `libcuda` loaded. When `nvidia-smi` gives no CUDA version, this one decides the generators' version check (`host-cuda`). The driver line logs both readings.
    - **A failed GPU check** also logs the `libcuda` that vLLM's engine process mapped (`/proc/<pid>/maps`), and what `nvidia-smi` printed or its error, cut short.
    - **A phase's start:** a phase never starts before the last read that showed the phase before it: Salad's `update_time` did not move when an instance went from downloading to creating, so the check gave `downloading_s=0 creating_s=483.9` for 5 min 20 s of download and 2 min 13 s of creating.
    - **Salad's answers 502, 503 and 504:** Codeman's adapter tries a `GET` or a `DELETE` again a few times, with a short wait; the check's end got `504` from `DELETE`.
    - Done when unit tests cover each, and the docs say so.
    - **Done** (this commit): [what libcuda says](../inference/pods.md#what-libcuda-says), [CUDA and the host](../inference/pods.md#creating), [the third stage](../inference/pods.md#the-third-stage), [the generators' GPU check](../inference/pods.md#the-generators-gpu-check), [a Salad pod's phases](../inference/pods.md#a-salad-pods-phases), Salad's retries under [creating](../inference/pods.md#creating), and [the check on Salad](../development/e2e/suite.md#on-salad). `probeLibcuda` runs `LIBCUDA_PROBE_CODE` (`ctypes` only: `libcuda.so.1`, the `libcuda` paths of `/proc/self/maps`, `cuDriverGetVersion`, then `cuInit(0)`, each printed as `libcuda.<key>=<value>` at once, so that a crash in `cuInit` leaves the version) with `-X faulthandler -I -c`, the generators' bare environment and a 30 s timeout (`LIBCUDA_PROBE_MS`) through `spawnCheck`; `libcudaReading` gives `{ version, paths, error }`, the error naming a load that failed, a `CUresult` (with `cuGetErrorName`'s name), "cuInit did not return: the probe exited with SIGSEGV", a timeout or a start that failed. The Python is the image's `python3` when `findCommand` finds one (vLLM's image), run at the third stage's start inside `generatorVariant`, before the manifest; else the generators' own, through `PrepareOptions.installedPython`: `prepareGenerators` now downloads and unpacks Python alone, after the manifest, the locks and the disk's check, and before the other files. So the refusal comes before the wheels and the models download either way. `generatorsCudaRefusal` takes `libcuda`'s version when it gives one, which the CUDA runtime sees, else `nvidia-smi`'s, and refuses below `GENERATORS_MIN_CUDA` with `HostCudaTooOld` (`host-cuda`), as before; vLLM's `checkDriverCuda` is unchanged. On a pod with generators, `driverLine` waits for the reading and adds "; libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1)", ", which the generators' version check takes" when the versions differ, ", but …" for a failure, or "; libcuda gave no CUDA version: …"; a pod without generators logs the line as before. A failed check's reason names `libcudaText` beside `nvidia-smi`'s: "(nvidia-smi: no driver version, no CUDA version; libcuda: CUDA 13.0)". `checkGeneratorsGpu` takes `context`, which `gpuCheckContext` fills: once any family failed, "Generators: the engine's processes mapped …." from `mappedLibcuda` (the engine's started PID and its descendants by `/proc/*/stat`'s parent, at most 4,096 entries and 64 processes, their `/proc/<pid>/maps`, failures read as nothing) or "Generators: no engine process mapped libcuda.", and "Generators: nvidia-smi printed: …" (`nvidiaSmiSaid`: the first 6 lines that are not a table's border, joined with " / ", cut to 400 characters) or "Generators: nvidia-smi failed: …". `PodPhases.see` starts a new phase at `max(last read that showed a phase, min(read, phaseSince))`, the first read keeping the old rule, for the lengths and the log line alike; Runpod's `startedAt` older than the last read still `STARTING` gives way to that read. `saladFetch`, used by `Salad.#request` and the check's own `request`, tries a `GET` or a `DELETE` again after 2, 4 and 8 s (`SALAD_RETRY_MS`) on 502, 503, 504 or a `TypeError` from `fetch`, never a `POST`; `Salad` takes an optional `wait`; an error after retries says "failed with 504 after 4 tries". Unconfirmed on a pod: whether `cuDriverGetVersion` and `/proc/self/maps` work under WSL2 as on Linux, which `libcuda` paths WSL2 maps (the stub in `/usr/lib/wsl/lib` and the driver store's), whether vLLM's image has a forward-compatibility `libcuda` that differs from `nvidia-smi`, and whether Salad's WSL2 driver says CUDA 13.0, which `GENERATORS_MIN_CUDA` lets through: the probe then measures, but does not refuse, the hosts whose generators crashed.

39. **The generators on CUDA 13.0** (decision 31).
    - **The trees:** each family resolved again as in [how the trees were resolved](../development/dependencies.md#how-the-trees-were-resolved), with `torch==2.14.1` and the variants `cpu` and `cu130`; each version checked on OSV.dev, the licenses listed. A new advisory, a package that drops out or comes in with a license that is not permissive, or a family whose requirements no longer resolve with torch 2.14.1 stops the step for the maintainer.
    - **The variant** `cu130` replaces `cu132` in the manifest, the locks, the gateway and the docs; `GENERATORS_MIN_CUDA` stays 13.0.
    - **WSL's `nvidia-smi` header:** `KMD Version` and `CUDA UMD Version` read as the driver's version and its CUDA version, as `Driver Version` and `CUDA Version` are.
    - Done when unit tests pass with the new locks, the audit log records the trees, and the docs say so. The maintainer then runs the CPU suite's generators group, a Runpod `generate` dispatch and a Salad one.
    - **Done** (this commit): [how the trees were resolved](../development/dependencies.md#how-the-trees-were-resolved), the [audit log](../development/dependencies.md#audit-log), [re-lock the generators](../development/dependencies.md#re-lock-the-generators), [the third stage](../inference/pods.md#the-third-stage), [CUDA and the host](../inference/pods.md#creating), [the generators' GPU check](../inference/pods.md#the-generators-gpu-check) and the [release policy](../security/release-policy.md#a-groups-generators). `scripts/lock-generators.ts` resolved both families again in Docker (`python:3.12-slim`, linux/amd64, pip 26.3, PyPI before 2026-12-01) with `TORCH = "2.14.1"`, and `GENERATOR_VARIANTS` is `["cpu", "cu130"]`: `generators/locks/<family>-cu130.json` replace the `cu132` ones, and the manifest names them; its models and TripoSR's sources did not change. Unpinned, pip took torchvision 0.29.2 and torchaudio 2.11.1 from PyPI into the `cu130` trees: CUDA 13.2 builds (`version.py` says `+cu132`), torchvision's with its own CUDA 13.2 `libcudart`, since PyTorch built neither for `cu130`. So the script pins `torchvision==0.29.1` and `torchaudio==2.11.0`, the newest on the `cu130` index and the ones released with torch 2.14.1, for both variants. The trees keep their sizes, 73 / 92 wheels for diffusers and 51 / 70 for TripoSR (`cpu` / `cu130`). On `cpu`, only torch (2.15.0 to 2.14.1) and torchaudio (2.11.1 to 2.11.0) or torchvision (0.29.2 to 0.29.1) change. On `cu130`, also `cuda-toolkit` 13.2.2 to 13.0.3, `triton` 3.9.0 to 3.8.0, `nvidia-cudnn-cu13` 9.26.0.51 to 9.24.0.43, `nvidia-nvshmem-cu13` 3.7.2 to 3.4.5, and `nvidia-cublas`, `-cuda-cupti`, `-cuda-nvrtc`, `-cuda-runtime`, `-cufft`, `-cufile`, `-cusolver`, `-cusparse` and `-nvtx` to their CUDA 13.0 releases; `nvidia-curand` 10.4.0.35 comes in (torch 2.14.1 asks `cuda-toolkit[curand]`) and `nvidia-cuda-cccl` goes, both under NVIDIA's license, as the other CUDA libraries. `cuda-bindings` 13.5.0 and `nvidia-nvjitlink` 13.5.37 stay, as constrained. 105 releases in all: every SHA-256 matched its index, every release was at least 7 days old on 2026-12-14, OSV.dev (`querybatch`, 101 versions) found no advisory, and no license is new: Apache-2.0, BSD and MIT for torch's three, NVIDIA's for the CUDA libraries, LGPL `soxr` and MPL-2.0 as before. In the gateway, `generatorVariant` returns `cu130`, which picks the CUDA device and the GPU check; the fakes, tests and log examples say torch 2.14.1+cu130 (CUDA 13.0). `driverVersions` reads WSL2's `KMD Version` as the driver's version and `driverCudaVersion` its `CUDA UMD Version`, so the driver's line, the generators' and vLLM's checks of CUDA (`checkDriverCuda`) and Ollama's GPU refusal (`hostGpu`) all read Salad's header. `GENERATORS_MIN_CUDA` stays 13.0. Unconfirmed until the maintainer's runs: whether torch 2.14.1+cu130 passes the GPU check on Salad's WSL2 hosts, whether torchaudio 2.11.0, built for torch 2.11, runs VoxCPM2 and whether torchvision 0.29.1 runs BiRefNet and TripoSR on 2.14.1 (the CPU suite's generators group), and whether `nvidia-nvjitlink` 13.5 beside the CUDA 13.0 runtime matters on Runpod's CUDA 13.0 drivers.

40. **A download that resumes,** found by the Salad dispatch of 2026-12-14 at `ec704fc`: the generators' download from Hugging Face failed after 28 minutes, the first of Wan2.2's five transformer shards having broken off three times (`terminated`, then `it stalled`), and each try starting the file again from its first byte.
    - **Resume:** a try that breaks keeps its partial file and the hash of its bytes; the next asks the rest with `Range: bytes=<n>-`, and goes on when the answer is `206` with a `Content-Range` that starts at `n`, else starts the file again. The SHA-256 is still checked on the whole file.
    - **Tries by progress:** a download fails after 3 tries in a row that add no byte, or after 20 tries in all; the wait between tries stays.
    - Done when unit tests cover a download that resumes, a server that ignores `Range`, one that answers another `Content-Range`, the tries without progress, and the docs say so.
    - **Done** (this commit): [the third stage](../inference/pods.md#the-third-stage) and [a download that breaks](../inference/pods.md#a-download-that-breaks). `download` in `generators.ts` keeps its partial file and the SHA-256 of exactly its bytes: each chunk is written whole, through a file handle at its offset, before it is hashed and counted, and a partial file whose size on disk differs from the count after a failure starts again. A try after `n` kept bytes sends `Range: bytes=<n>-`; a `206` whose `Content-Range` starts at `n` goes on, a `200` starts the file again with its body, and a `206` with another or a malformed `Content-Range`, or a `416`, starts it again at the next try. The disk check takes the answer's `Content-Length`, the rest on a `206`, with the 2 GB kept. `TRIES = 3` gives way to `IDLE_TRIES = 3`, tries in a row that add no byte, and `MAX_TRIES = 20`; the wait is `retryMs` (5 s) times the idle tries in a row, at least once, at most 60 s. A failed try logs "failed at 1.2 of 2.3 GB (terminated); trying again from there.", in MB below a GB, or "failed (…); trying again." when nothing is kept; the final error keeps its form, and the partial file is deleted on it, on `TamperedFile` and on `DiskFull`. Node.js 24's `fetch` keeps `Range` across a redirect to another origin (it drops `Authorization` only), checked locally and by the tests, which serve the file behind a `302` from another origin. Hugging Face's CDN answered a range of Wan2.2's first transformer shard with `206`, after the `resolve` redirect (curl, 2026-12-14). Unconfirmed until the maintainer's Salad `generate` dispatch: whether the shards then finish on a home connection.

41. **The video in bfloat16, and the host's memory blamed rightly,** found by the same dispatch: the video's job ran the host out of memory at its limit of 46.6 GiB, 9.6 GiB above the 37 GB that Codeman asked; Runpod's system log said "high memory utilization - 38.41GiB / 46.57GiB" once Wan2.2 had loaded. `WanImageToVideoPipeline.from_pipe(text, …)`, given no dtype, casts the pipelines' shared components to float32 (diffusers 0.43.0's `from_pipe` defaults to it and calls `new_pipeline.to(dtype=dtype)`), so Wan2.2's transformer and text encoder held float32 weights, twice their bfloat16 size, on the host and on the GPU; diffusers warned so ("Casting directly with `to()` …"). The video's measures so far, its GPU peak included, were of float32 weights.
    - **The fix:** the image-to-video pipeline shares the text pipeline's components without any cast: bfloat16 on a GPU, the VAE kept in float32 as the card asks, and the modules diffusers keeps in float32 left so.
    - **The blame:** a job that runs the host out of memory when its limit is at or above what Codeman asked is Codeman's estimate's fault, a `fail`, not the host's; below it, the host's, as now.
    - Done when the generator server's tests cover the components' dtypes after the load, the gateway's tests cover both blames, and the docs say so.

### The E2E workflow's parameters

| Run | Inputs of `e2e.yml` | Secrets and variables, in the `E2E` environment | Cost |
| --- | --- | --- | --- |
| The CPU suite, every group | `check=suite`, `selectors` empty: one job per Docker profile, `generators` among them | None: every key is a fake's | Runner minutes |
| The `generators` group alone | `check=suite`, `selectors=generators` | None | Runner minutes |
| The pod's `generate` check | `check=pod`, `pod-checks=generate`, `provider` `runpod` or `salad`, `generate-kinds` from `image,video,speech,music,3d`, `generate-engine` `vllm` (default) or `ollama`, `generate-settings` `cheap` (default) or `default`, `vllm-swap` `sleep` (default) or `restart`, ignored on Ollama, `gpu=auto` or on Runpod an ID such as `NVIDIA GeForce RTX 5090` or `NVIDIA RTX PRO 6000 Blackwell Server Edition`, `community`, `max-usd` | On Runpod, `CODEMAN_RUNPOD_API_KEY`; on Salad, the secret `CODEMAN_SALAD_API_KEY` and the variables `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`, as for the other pod checks | Up to US$ 2 per dispatch, or its `max-usd`, at most 5 (decision 22) |
| The OpenRouter check | `check=openrouter`, `openrouter-kinds` from `image,video,speech` | `CODEMAN_OPENROUTER_API_KEY`, new: a regular OpenRouter API key, not the management key, whose remaining limit is at most US$ 1 | Up to US$ 1 per dispatch |

- The `generators` group runs on linux/amd64 only. It needs about 9 GiB of Docker memory and 20 GB of disk, and downloads about 3.5 GB in its seed: estimates, not measurements.
- Decision 6's measurements take one `generate` dispatch per `vllm-swap` mode, and video one of its own, since it alone takes about 10 to 15 minutes and 35 GB.
- Step 13's measurements are recorded here when the maintainer dispatches the checks.

**The next dispatches,** after step 21, each recorded below once run:

1. Ollama on Runpod, cheap settings, every kind:

   ```sh
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-engine=ollama -f generate-kinds=image,video,speech,music,3d
   ```

2. Salad, vLLM, every kind, on a class of 24 GB or more (the check's choice):

   ```sh
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f provider=salad \
     -f pod-checks=generate -f generate-kinds=image,video,speech,music,3d
   ```

3. Every kind at the generator server's defaults, on an RTX 5090 (32 GB), for decision 19: the video alone, since at its defaults it may take most of the run's 60 minutes, then the other kinds. On Salad, drop `gpu`: a video at `default` prefers its 32 GB classes.

   ```sh
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA GeForce RTX 5090" -f generate-kinds=video
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA GeForce RTX 5090" -f generate-kinds=image,speech,music,3d
   ```

4. Step 24's peaks at the server's defaults, for step 25: on the RTX 5090, (3)'s two dispatches, run once; then the same on an RTX PRO 6000 Server Edition (96 GB), the video alone first, with `-f max-usd=3` on Secure Cloud, where it costs US$ 2.69 an hour. The check refuses a GPU whose price would take the hour past the cap (`over_cap`).

   ```sh
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA GeForce RTX 5090" -f generate-kinds=video
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA GeForce RTX 5090" -f generate-kinds=image,speech,music,3d
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA RTX PRO 6000 Blackwell Server Edition" -f community=false -f max-usd=3 -f generate-kinds=video
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f generate-settings=default -f gpu="NVIDIA RTX PRO 6000 Blackwell Server Edition" -f community=false -f max-usd=3 \
     -f generate-kinds=image,speech,music,3d
   ```

5. After step 25, step 27's side by side on the RTX PRO 6000: every kind at cheap settings, once with vLLM and once with Ollama. Each `generate.<kind>` line should say `swaps=false`, with `chat_during_job_http_status=200` and `gpu_peak_mib` below `gpu_memory_mib`.

   ```sh
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f gpu="NVIDIA RTX PRO 6000 Blackwell Server Edition" -f community=false -f max-usd=3 -f generate-kinds=image,video,speech,music,3d
   gh workflow run e2e.yml --ref features/multi-service-supervisor -f check=pod -f pod-checks=generate \
     -f gpu="NVIDIA RTX PRO 6000 Blackwell Server Edition" -f community=false -f max-usd=3 -f generate-engine=ollama \
     -f generate-kinds=image,video,speech,music,3d
   ```

### What the checks measured


**The OpenRouter check, 2026-12-10,** dispatched by the maintainer with `openrouter-kinds=image,video,speech`:

| Kind | Result | What it showed |
| --- | --- | --- |
| `image` | Failed | FLUX.2 [klein] 4B's catalog entry lists WebP, PNG and JPEG, but it joins its two providers': only AkashML writes WebP, and the job found no provider for it, since Black Forest Labs takes PNG and JPEG only. The tools now take what every provider takes, from the model's endpoints record (decision 14's "where the model takes it"); the check asks for PNG. Run again with `openrouter-kinds=image` at `6756802`: passed, a PNG of 663,211 bytes, 0.014 USD, counted against the key's limit; 12 seconds. |
| `video` | Passed | Wan 3.0, 2 seconds at 480p: MP4 with H.264 and AAC (`avc1`, `mp4a`), 0.06 USD, which counted against the key's limit; 50 seconds. |
| `speech` | Passed | Kokoro 82M: MP3, 0.000036 USD, which counted against the key's limit (decision 15's question: it does); 11 seconds. |

- **Zero data retention:** the maintainer had to turn it off on the account. OpenRouter refuses image and speech jobs when the account requires it, and video is not eligible ([image job](../web/openrouter/create-an-image-generation-job.md), [video generation](../web/openrouter/video-generation.md#lifecycle)). The [OpenRouter page](../inference/openrouter.md#their-output) says so.

**The pod's `generate` check, 2026-12-10,** at `6756802`, every kind (`generate-kinds=image,video,speech,music,3d`), on Runpod's NVIDIA L4 (24 GB) of Secure Cloud at 0.69 USD an hour, once per `vllm-swap` mode. Every kind passed in both. A third dispatch, `sleep` on a Community Cloud RTX 4090, failed before any generator: vLLM did not start, with "CUDA unknown error", a fault of that host; the same mode passed on Secure Cloud.

| Kind | Model | Peak over the GPU's memory before the job | Load | Run |
| --- | --- | --- | --- | --- |
| `image`, 512 × 512, 4 steps | FLUX.2 [klein] 4B | 8,262 to 8,264 MiB | 5.4 to 7.2 s | 23 to 28 s |
| `video`, 640 × 352, 25 frames, 20 steps | Wan2.2 TI2V-5B | 22,224 MiB | 33 to 40 s | 158 to 167 s |
| `speech`, 10 seconds | VoxCPM2 | 6,056 to 6,058 MiB | 18 to 24 s | 25 to 33 s |
| `music`, 10 seconds | ACE-Step 1.5 XL turbo | 8,280 MiB | 5.7 to 7.6 s | 19 to 23 s |
| `3d`, resolution 128 | TripoSR | 4,980 to 4,982 MiB | 8.6 to 9.7 s | 14 to 15 s |

| vLLM's swap | Unload | Load after each job | The chat after it | The GPU while vLLM is out | Whole check |
| --- | --- | --- | --- | --- | --- |
| `restart` | 0.7 to 0.8 s | 38 to 42 s | 30 to 40 s | 0 MiB | 1,226 s, 0.234 USD |
| `sleep` | 0.1 to 1.2 s | 0.6 s | 0.2 to 1.2 s | 316 MiB | 761 s, 0.145 USD |

- **The peaks were measured at the check's cheap settings,** not at the server's defaults or caps: a video at its default 1,280 × 704 and 121 frames needs more than it took at 640 × 352 and 25 frames, when the GPU reached 22,540 MiB of the L4's 24 GB.
- **vLLM took about 20.4 GiB after each load** (20,700 to 20,888 MiB), its share of the GPU.
- **The third stage took 276 to 398 seconds** to download and install every kind's generators; vLLM's first start took 452 seconds on the `restart` pod and 91 on the `sleep` pod.
- **Not covered then:** an Ollama group pod on a GPU, and Salad: the check ran vLLM on Runpod only. The [CPU suite](../development/e2e/suite.md) covers Ollama's swap with tiny models.

**The pod's `generate` check with Ollama, 2026-12-11,** every kind at `generate-settings=cheap`, `qwen2.5:0.5b` as the primary, on Runpod. Three dispatches:

| Commit | GPU | Result |
| --- | --- | --- |
| `e4ea551` | RTX 3090, Community Cloud | Every kind passed but `video`: its server was killed with `SIGKILL` while loading Wan2.2, most likely by the host's memory (decision 23, step 29). Install 817 s. |
| `4802356` | RTX 4090, Community Cloud, 0.34 USD an hour | The start failed: Ollama put none of the model on the GPU, a host it could not use (decision 24, step 30). 0.022 USD. |
| `4802356` | RTX 3090, Secure Cloud, 0.50 USD an hour, `host_memory_gb=37` | Every kind passed; 865 s, 0.119 USD. |

The Secure Cloud dispatch, the first video on an Ollama pod and with the host's memory asked:

| Kind | Peak over the GPU's memory before the job | Load | Run | The chat after it |
| --- | --- | --- | --- | --- |
| `image` | 8,348 MiB | 7.9 s | 33 s | 49.8 s |
| `video` | 22,308 MiB | 81.9 s | 179 s | 0.6 s |
| `speech` | 5,734 MiB | 40.8 s | 44 s | 1.3 s |
| `music` | 8,364 MiB | 10.2 s | 31 s | 0.6 s |
| `3d` | 4,584 MiB | 15.7 s | 24 s | 1.0 s |

- **Ollama's swap:** 0.2 to 0.4 s to unload, the GPU then at 1 MiB; 2.7 to 2.9 s to load again, the GPU then at 1,198 MiB.
- **The first chat after a job is slow on Ollama,** 49.8 s here and 65 s on the Community Cloud 3090, while the later ones take about a second and vLLM's with sleep took 0.2 to 1.2 s; decision 25.
- **The pod started in 114 s** and its third stage installed in 339 s; Community Cloud's install had taken 817 s.

**The pod's `generate` check with vLLM on Salad, 2026-12-11,** at `2a79394`, every kind at `generate-settings=cheap`, `vllm-swap=sleep`, `host_memory_gb=38`; `result=fail`, 2,515 s, 0.105 USD.

- **The first pod got no machine** within 10 minutes (`PodUnavailable`), and the check moved to a second, a Community RTX 3090 Ti at 0.22 USD an hour.
- **The second pod served in 799 s.** Salad's console showed 8 s to get a node, 10 min 16 s to download the image, and 1 min 40 s to start; the check's fields came later (step 33).
- **vLLM** served in 62 s, its first chat took 0.4 s, and it slept and woke in 0.3 to 0.5 s around each job.
- **The third stage installed in 1,011 s,** 15 minutes of them downloading the generators' 182 files; Runpod's Secure Cloud had taken 339 s in all.
- **Every generator crashed** with `SIGSEGV` (decision 28): `image`, `video`, `speech` and `3d` failed in about 7 s each, and `music` got a `503`, the diffusers server having stopped 3 times in 30 minutes.

**The same check again, 2026-12-11,** at `14c9093`: `result=fail`, 1,623 s, nothing billed, Salad billing only from `running` ([how SaladCloud works](../web/salad/salad-container-engine-overview-how-saladcloud-works.md)); the check's 0.09 USD is its upper bound.

- **A Community RTX 3090 got its node in 23 s,** then downloaded the image for 1,595 s and reached 24% (`pulling_progress=0.24`) before the 25 minutes ran out. The check ended the run there: only a pod without a node moves it to another.
- **Salad's advice** for a node downloading for more than 2 minutes per GB of image is to reallocate it, its network likely slow ([stuck downloading](../web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-stuck-downloading)); the rule waits for decision 27.
- **Step 34 never ran:** the pod never served, and its log's file said so.

**The same check again, 2026-12-14,** at `0f0c69e`: `result=fail`, stopped at its 60 minutes, US$ 0.005 billed. From Salad's console (the check kept nothing of the start, decision 30), each node an RTX 3090:

| Node | Downloading | Then |
| --- | --- | --- |
| 1 | 5 min | Reallocated for its pace |
| 2 | 18 min 30 s | Reallocated at the budget, 18 min 25 s for 9.2 GB |
| 3 | 18 min 30 s | Likewise |
| 4 | 13 min 37 s, about 11 MB/s | Started in 1 min 35 s, running 58 min into the run |

- **Of the 6 nodes of the 3090 class seen on Salad,** 2 downloaded within the budget: a 3090 Ti in 10 min 16 s, and node 4 here.
- **Step 34 never ran:** the check stopped 90 s after the container started; its log's fetch got `503` from Salad's gateway.

**The same check on an RTX 5090, 2026-12-14,** at `7c32982`, chosen with `gpu` (step 37): `result=fail`, 1,323 s, 0.133 USD, at 0.60 USD an hour.

- **The node** came in 36 s, **downloaded the image in 5 min 20 s,** about 29 MB/s, a third of its 18 min 25 s budget, and created the container in 2 min 13 s; the check's `downloading_s=0 creating_s=483.9` were wrong (step 38).
- **vLLM** served 217 s after the gateway started, 124 s of them capturing CUDA graphs; its first chat took 0.4 s.
- **The generators** downloaded their 182 files and installed in 12.3 minutes; both families' GPU check then crashed with `SIGSEGV` in `torch._C._cuda_init()`, and every kind failed with the check's message (decision 28).
- **The pod's end** got `504` from Salad's `DELETE`; the cleanup deleted it 15 s later.

**The same check again, 2026-12-14,** at `0cf816b`, on an RTX 5090: `result=fail`, 911 s, 0.094 USD.

- **The node** came in 45 s and **downloaded the image in about 2 minutes,** reaching 100% 85 s after its first read; `downloading_s=138.2 creating_s=158.4`, with step 38's clamp. Both RTX 5090 nodes seen downloaded within a third of the budget or less; the RTX 3090 class's mostly did not.
- **vLLM** served in 563 s from the pod's creation, and the generators downloaded and installed in 9 minutes.
- **Step 38's probe:** `libcuda` says CUDA 13.5, `cuInit` passes; the GPU check of both families still crashed in `torch._C._cuda_init()` (decision 31).

**The CPU suite's `generators` group, 2026-12-14,** at `ec704fc`, dispatched by the maintainer: passed, on torch 2.14.1+cpu with torchvision 0.29.1 and torchaudio 2.11.0 (step 39).

**The `generate` check on a Salad RTX 5090 again, 2026-12-14,** at `ec704fc`: `result=fail`, 3,613 s, 0.297 USD.

- **The driver line** read WSL's header: "The host's driver is 621.14, for CUDA 13.5; libcuda says CUDA 13.5 (/usr/lib/x86_64-linux-gnu/libcuda.so.1)."
- **The first node was slow:** 76% of the image after 18 min 51 s, reallocated at the budget; the second downloaded it in 6 min. Of the 3 RTX 5090 nodes seen, 2 were fast.
- **vLLM** served 37.6 minutes after the pod's creation, 398 s after the gateway started.
- **The generators' download failed** after 28 minutes: Hugging Face's connections broke off again and again (`terminated`, `fetch failed`), and the first of Wan2.2's transformer shards failed its three tries, each from its first byte (step 40). The GPU check never ran: decision 31's fix is not yet seen on Salad.

**The `generate` check with Ollama on Runpod, 2026-12-14,** at `ec704fc`, on a Secure Cloud RTX A5000 at 0.27 USD an hour: `result=infrastructure`, 728 s, 0.054 USD.

- **torch 2.14.1+cu130 ran on the GPU** for both families, on a driver for CUDA 13.2 (595.112.07); `image`, `speech`, `music` and `3d` passed, at GPU peaks of 8,287, 5,689, 8,317 and 4,523 MiB.
- **The video ran the host out of memory** (step 41).
- **The pod** served in 121 s; its first read already said running (decision 32); the system log showed the pull's end 72 s after the creation. The generators installed in 5.2 minutes.
- **The chat before any job took 41.9 s,** the later ones 1.1 to 2.9 s (decision 25).

## Out of scope

- Generators on Serverless.
- 3D on OpenRouter, which has no 3D output; music on OpenRouter, by decision 13.
- OpenRouter's webhooks, video editing, extension and upscaling, voice cloning, and choosing a provider per generator.
- Textures for 3D meshes: TripoSR's carry vertex colours.
- Direct3D-S2, considered for decision 16 for its better meshes: not done, since it needs flash-attn, torchsparse and a CUDA extension built from source.
- Models on pods outside decision 1's answer; settings that choose a generator's version.
- Several GPUs per pod.
- Splitting a pod's cost other than by requests.
- Sound effects, and audio kinds besides speech and music.
- Voice cloning on pods: VoxCPM2 speaks from the text alone, a voice described in the text included; no reference audio.
